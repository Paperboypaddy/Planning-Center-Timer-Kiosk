import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/models.dart';

Future<HttpServer> bind(int id, void Function(HttpRequest) handle) async {
  final context = SecurityContext(withTrustedRoots: false)
    ..useCertificateChain('test/fixtures/kiosk$id-cert.pem')
    ..usePrivateKey('test/fixtures/kiosk$id-key.pem');
  final server = await HttpServer.bindSecure(
    InternetAddress.loopbackIPv4,
    0,
    context,
  );
  server.listen(handle);
  return server;
}

void main() {
  test('the pairing seed matches the kiosk and each commitment is new', () {
    expect(
      pairingSeed('kiosk', 'phone'),
      'BKutokGAi4PQZr4vIpQVLQSKSIIMgtkhxltBuBqORsc=',
    );
    final one = pairingCommitment(), two = pairingCommitment();
    expect(base64Decode(one.nonce), hasLength(32));
    expect(one.commit, matches(r'^[A-Za-z0-9_-]{43}$'));
    expect(one.nonce, isNot(two.nonce));
  });
  test('discovery sends no HTTP; requests pin exact leaf and reject changed identity before cookies are sent', () async {
    final requests = <String>[];
    final cookies = <String?>[];
    void handle(HttpRequest request) {
      requests.add(request.uri.path);
      cookies.add(request.headers.value(HttpHeaders.cookieHeader));
      request.response.headers.contentType = ContentType.json;
      request.response.cookies.add(
        Cookie('kiosk_session', 'synthetic')
          ..httpOnly = true
          ..secure = true,
      );
      request.response.write(jsonEncode({'ok': true}));
      request.response.close();
    }

    final one = await bind(1, handle), two = await bind(2, handle);
    addTearDown(() async {
      await one.close(force: true);
      await two.close(force: true);
    });
    final client = HttpsKioskApi();
    final kiosk = await client.inspect(
      kioskAddress('127.0.0.1:${one.port}'),
      'Test',
    );
    expect(requests, isEmpty);
    for (final step in ['start', 'reveal', 'finish']) {
      final paired = await client.request(
        kiosk,
        'pairing/$step',
        body: {},
        cookie: 'kiosk_session=secret',
      );
      expect(paired.cookie, isNull);
      expect(cookies.last, isNull);
    }
    await client.request(
      kiosk,
      'pairing/showqr',
      body: {},
      cookie: 'kiosk_session=synthetic',
    );
    expect(cookies.last, 'kiosk_session=synthetic');
    final result = await client.request(
      kiosk,
      'auth/status',
      cookie: 'kiosk_session=synthetic',
    );
    expect(result.json['ok'], true);
    expect(result.cookie, 'kiosk_session=synthetic');
    expect(cookies.last, 'kiosk_session=synthetic');
    final rotated = Kiosk(
      name: kiosk.name,
      address: kioskAddress('127.0.0.1:${two.port}'),
      der: kiosk.der,
    );
    await expectLater(
      client.request(
        rotated,
        'auth/login',
        body: {'password': 'synthetic'},
        cookie: 'kiosk_session=secret',
      ),
      throwsA(isA<HandshakeException>()),
    );
    expect(requests, [
      '/api/pairing/start',
      '/api/pairing/reveal',
      '/api/pairing/finish',
      '/api/pairing/showqr',
      '/api/auth/status',
    ]);
  });
  test('a kiosk redirect is refused with no second request', () async {
    final paths = <String>[];
    final server = await bind(1, (request) {
      paths.add(request.uri.path);
      request.response.statusCode = 302;
      request.response.headers.set(
        HttpHeaders.locationHeader,
        '/api/auth/status',
      );
      request.response.close();
    });
    addTearDown(() => server.close(force: true));
    final api = HttpsKioskApi();
    final kiosk = await api.inspect(
      kioskAddress('127.0.0.1:${server.port}'),
      'Test',
    );
    await expectLater(
      api.request(kiosk, 'timer'),
      throwsA(isA<ApiException>().having((e) => e.status, 'status', 502)),
    );
    expect(paths, ['/api/timer']);
  });

  test('a stalled TLS handshake releases the discovery probe', () async {
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final peers = <Socket>[];
    final peerClosed = Completer<void>();
    server.listen((peer) {
      peers.add(peer);
      peer.listen(
        (_) {},
        onDone: () {
          if (!peerClosed.isCompleted) peerClosed.complete();
        },
      );
    });
    addTearDown(() async {
      for (final peer in peers) {
        peer.destroy();
      }
      await server.close();
    });
    final api = HttpsKioskApi();
    await expectLater(
      api.inspect(kioskAddress('localhost:${server.port}'), 'Stalled'),
      throwsA(isA<TimeoutException>()),
    );
    await peerClosed.future.timeout(const Duration(seconds: 3));
  });
}
