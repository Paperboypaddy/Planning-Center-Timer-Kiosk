import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'models.dart';

class ApiException implements Exception {
  const ApiException(this.status, this.message, {this.code});
  final int status;
  final String message;
  final String? code;
  @override
  String toString() => message;
}

class ApiResult {
  const ApiResult(this.json, this.cookie);
  final Json json;
  final String? cookie;
}

abstract interface class KioskApi {
  Future<Kiosk> inspect(Uri address, String name);
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  });
}

class HttpsKioskApi implements KioskApi {
  static final _routes = RegExp(r'^[a-z]+(?:[/-][a-z]+)*$');
  static bool _valid(X509Certificate cert) {
    final now = DateTime.now();
    return !now.isBefore(cert.startValidity) && !now.isAfter(cert.endValidity);
  }

  // Bluetooth is slow, and only its bridge uses this phone's own address.
  static int _patience(Uri address) => address.host == '127.0.0.1' ? 4 : 1;

  @override
  Future<Kiosk> inspect(Uri address, String name) async {
    // Complete a credentials-free TLS handshake. This proves the endpoint
    // possesses the observed certificate key before it becomes a candidate.
    final raw = await RawSocket.connect(
      address.host,
      address.port,
      timeout: const Duration(seconds: 4),
    );
    RawSecureSocket? socket;
    final handshake = RawSecureSocket.secure(
      raw,
      host: address.host,
      context: SecurityContext(withTrustedRoots: false),
      onBadCertificate: _valid,
    );
    try {
      socket = await handshake.timeout(
        const Duration(seconds: 5) * _patience(address),
      );
      final cert = socket.peerCertificate;
      if (cert == null || !_valid(cert)) {
        throw const HandshakeException('Kiosk certificate missing or expired.');
      }
      return Kiosk(
        name: name,
        address: address,
        der: Uint8List.fromList(cert.der),
      );
    } on TimeoutException {
      // A completed late handshake must not leave a connection behind.
      unawaited(
        handshake.then<void>((lateSocket) async {
          await lateSocket.close();
        }, onError: (Object _) {}),
      );
      rethrow;
    } finally {
      await (socket ?? raw).close();
    }
  }

  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    if (!_routes.hasMatch(path)) throw ArgumentError.value(path);
    // Showing the QR code is a signed-in operator action.
    final pairing =
        path == 'pairing/start' ||
        path == 'pairing/reveal' ||
        path == 'pairing/finish';
    final client = HttpClient(
      context: SecurityContext(withTrustedRoots: false),
    );
    final patience = _patience(kiosk.address);
    client.connectionTimeout = const Duration(seconds: 3) * patience;
    client.findProxy = (_) => 'DIRECT';
    client.badCertificateCallback = (cert, host, port) =>
        _valid(cert) &&
        certificateId(cert.der) == kiosk.id &&
        host == kiosk.address.host &&
        port == kiosk.address.port;
    final timeout = path == 'auth/status'
        ? const Duration(seconds: 4)
        : path.startsWith('pco/') || (body != null && !pairing)
        ? const Duration(seconds: 30)
        : const Duration(seconds: 6);
    try {
      return await (() async {
        final url = kiosk.address.replace(path: '/api/$path');
        final request = await client.openUrl(
          body == null ? 'GET' : 'POST',
          url,
        );
        request.followRedirects = false;
        request.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
        if (!pairing && cookie != null) {
          request.headers.set(HttpHeaders.cookieHeader, cookie);
        }
        if (networkToken != null) {
          request.headers.set('X-Network-Token', networkToken);
        }
        if (body != null) {
          request.headers.contentType = ContentType.json;
          final bytes = utf8.encode(jsonEncode(body));
          request.contentLength = bytes.length;
          request.add(bytes);
        }
        final response = await request.close();
        final status = response.statusCode;
        if (status >= 300 && status < 400) {
          throw const ApiException(502, 'Unexpected redirect from kiosk.');
        }
        final text = await utf8.decoder.bind(response).join();
        Json data;
        try {
          data = Map<String, dynamic>.from(jsonDecode(text) as Map);
        } catch (_) {
          throw ApiException(status, 'Kiosk returned an invalid response.');
        }
        if (status >= 400) {
          throw ApiException(
            status,
            data['error'] as String? ?? 'Request failed ($status).',
            code: data['code'] as String?,
          );
        }
        String? newCookie;
        if (!pairing) {
          for (final value in response.cookies) {
            if (value.name == 'kiosk_session') {
              newCookie = '${value.name}=${value.value}';
            }
          }
        }
        return ApiResult(data, newCookie);
      })().timeout(timeout * patience);
    } finally {
      client.close(force: true);
    }
  }
}
