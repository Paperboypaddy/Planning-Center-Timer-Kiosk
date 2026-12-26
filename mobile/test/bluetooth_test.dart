import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/bluetooth.dart';
import 'package:servicetimer/src/models.dart';

import 'api_test.dart' show bind;

/// The kiosk's side of the radio: every connection goes to a local port.
class Radio extends BluetoothPlatform {
  Radio(this.port, {this.limit = 180, this.name});
  final int port, limit;

  /// The kiosk that a search finds, if any.
  final String? name;

  /// Runs while the kiosk still opens a connection.
  void Function()? opening;
  final _radio = StreamController<Json>.broadcast();
  final List<List<int>> written = [];
  final List<Socket> sockets = [];
  int connections = 0;
  bool inRange = true;

  @override
  Stream<Json> get events => _radio.stream;
  @override
  Future<void> startScan() async {
    if (name != null) _radio.add({'found': 'kiosk', 'name': name});
  }

  @override
  Future<void> stopScan() async {}
  @override
  Future<int> connect(String device) async {
    connections++;
    if (!inRange) throw const ApiException(503, bluetoothLost);
    return limit;
  }

  void notify(List<int> value) =>
      _radio.add({'data': Uint8List.fromList(value)});

  @override
  Future<void> write(Uint8List value) async {
    expect(value.length, lessThanOrEqualTo(limit));
    written.add(value);
    switch (value.first) {
      case 1:
        for (final old in sockets) {
          old.destroy();
        }
        final socket = await Socket.connect('127.0.0.1', port);
        sockets.add(socket);
        unawaited(socket.done.then<void>((_) {}, onError: (_) {}));
        if (opening != null) {
          opening!();
          // The phone gets each message by itself, in order.
          await Future<void>.delayed(Duration.zero);
        }
        socket.listen(
          (bytes) => bluetoothFrames(bytes, limit).forEach(notify),
          onDone: () {
            if (sockets.last == socket) notify([3]);
          },
          onError: (_) {},
        );
      case 2:
        if (value.length > 1) sockets.last.add(value.sublist(1));
      case 3:
        sockets.last.destroy();
    }
  }

  void drop() {
    for (final socket in sockets) {
      socket.destroy();
    }
    _radio.add({'lost': true});
  }

  @override
  Future<void> disconnect() async {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  // The binding replaces HttpClient. These tests need the real one.
  setUpAll(() => HttpOverrides.global = null);

  test('names and data values follow the contract', () {
    final id = base64Encode([0xa1, 0x0b, ...List.filled(30, 7)]);
    expect(bluetoothName(id), 'Service Timer A10B');
    final bytes = List.generate(45, (i) => i);
    final frames = bluetoothFrames(bytes, 20).toList();
    expect(frames.map((f) => f.length), [20, 20, 8]);
    expect(frames.every((f) => f.first == 2), isTrue);
    expect(frames.expand((f) => f.skip(1)), bytes);
    expect(bluetoothFrames(const [], 20), isEmpty);
    expect(bluetoothFrames(List.filled(19, 1), 20), hasLength(1));
    // Bluetooth refuses longer values, even when the connection offers more.
    final long = bluetoothFrames(List.filled(1200, 1), 514).toList();
    expect(long.map((f) => f.length), [512, 512, 179]);
  });

  test('the ordinary pinned client works through the bridge', () async {
    final seen = <(String, String?, String?)>[];
    final server = await bind(1, (request) async {
      final body = await utf8.decoder.bind(request).join();
      seen.add((
        request.uri.path,
        request.headers.value('x-network-token'),
        body.isEmpty ? null : body,
      ));
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode({'text': 'x' * 5000}));
      await request.response.close();
    });
    addTearDown(() => server.close(force: true));
    final radio = Radio(server.port);
    final link = await radio.open('kiosk');
    addTearDown(link.close);
    final api = HttpsKioskApi();
    final kiosk = await api.inspect(link.address, 'Nearby');
    expect(seen, isEmpty);
    final result = await api.request(
      kiosk,
      'network/join',
      body: {'ssid': 'Church', 'password': 'synthetic-wifi'},
      networkToken: 'N' * 43,
    );
    expect(result.json['text'], hasLength(5000));
    expect(seen.single.$1, '/api/network/join');
    expect(seen.single.$2, 'N' * 43);
    expect(jsonDecode(seen.single.$3!), {
      'ssid': 'Church',
      'password': 'synthetic-wifi',
    });
    // The radio sees one connection at a time, and never the password.
    expect(radio.written.where((v) => v.first == 1), hasLength(2));
    expect(radio.connections, 1);
    final carried = latin1.decode(radio.written.expand((v) => v).toList());
    expect(carried, isNot(contains('synthetic-wifi')));
  });

  test('another certificate behind the radio gets no request', () async {
    final paths = <String>[];
    void handle(HttpRequest request) {
      paths.add(request.uri.path);
      request.response.close();
    }

    final expected = await bind(1, handle), other = await bind(2, handle);
    addTearDown(() async {
      await expected.close(force: true);
      await other.close(force: true);
    });
    final api = HttpsKioskApi();
    final kiosk = await api.inspect(
      kioskAddress('localhost:${expected.port}'),
      'Known',
    );
    final link = await Radio(other.port).open('impostor');
    addTearDown(link.close);
    await expectLater(
      api.request(
        Kiosk(name: 'Known', address: link.address, der: kiosk.der),
        'auth/login',
        body: {'password': 'synthetic'},
      ),
      throwsA(isA<HandshakeException>()),
    );
    expect(paths, isEmpty);
  });

  group('with plain bytes', () {
    late ServerSocket echo;
    late Radio radio;
    late BluetoothLink link;
    setUp(() async {
      echo = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      echo.listen((socket) {
        socket.listen(socket.add, onDone: socket.destroy, onError: (_) {});
      });
      radio = Radio(echo.port);
      link = await radio.open('kiosk');
    });
    tearDown(() async {
      await link.close();
      await echo.close();
    });
    Future<Socket> phone() => Socket.connect('127.0.0.1', link.address.port);
    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 500 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
      expect(done(), isTrue);
    }

    int opened() => radio.written.where((v) => v.first == 1).length;

    test('a new connection ends the one before', () async {
      final first = await phone();
      final ended = first.drain<void>().then((_) {}, onError: (_) {});
      await until(() => opened() == 1);
      final second = await phone();
      await ended.timeout(const Duration(seconds: 5));
      second.add([7, 8]);
      expect(await second.first, [7, 8]);
      first.destroy();
      second.destroy();
    });

    test('late bytes of an old connection never reach the new one', () async {
      radio.opening = () {
        radio.notify([2, 99, 99]);
        radio.notify([3]);
      };
      final socket = await phone();
      socket.add([5]);
      expect(await socket.first, [5]);
      socket.destroy();
    });

    test('a kiosk that closes a new connection at once ends it', () async {
      final socket = await phone();
      await until(() => opened() == 1);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      radio.notify([3]);
      await socket.drain<void>().timeout(const Duration(seconds: 5));
      socket.destroy();
    });

    test('the kiosk can end a connection', () async {
      final socket = await phone();
      socket.add([1]);
      final bytes = <int>[];
      final ended = socket.forEach(bytes.addAll);
      await until(() => bytes.isNotEmpty);
      radio.notify([2, 4]);
      radio.notify([3]);
      await ended.timeout(const Duration(seconds: 5));
      expect(bytes, [1, 4]);
      socket.destroy();
    });

    test(
      'a dropped radio ends the request and the next one reconnects',
      () async {
        final address = link.address;
        final socket = await phone();
        socket.add([1]);
        await until(() => opened() == 1 && radio.written.length > 1);
        final ended = socket.drain<void>().then((_) {}, onError: (_) {});
        radio.drop();
        await ended.timeout(const Duration(seconds: 5));
        socket.destroy();

        radio.inRange = false;
        final failed = await phone();
        await failed
            .drain<void>()
            .then((_) {}, onError: (_) {})
            .timeout(const Duration(seconds: 5));
        failed.destroy();

        radio.inRange = true;
        final again = await phone();
        again.add([6]);
        expect(await again.first, [6]);
        expect(radio.connections, 3);
        expect(link.address, address);
        again.destroy();
      },
    );

    test('the listener returns after the background', () async {
      final address = link.address;
      await link.resume();
      expect(link.address, address);
      final socket = await phone();
      socket.add([9]);
      expect(await socket.first, [9]);
      socket.destroy();
    });

    test('silence is filled with empty values', () async {
      final quiet = BluetoothLink(
        radio,
        'kiosk',
        alive: const Duration(milliseconds: 20),
      );
      await quiet.start();
      await until(() => radio.written.where((v) => v.length == 1).length > 2);
      expect(radio.written.every((v) => v.first == 2), isTrue);
      await quiet.close();
    });
  });

  test('every problem of the radio has its own advice', () async {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    addTearDown(
      () => messenger.setMockMethodCallHandler(BluetoothPlatform.methods, null),
    );
    for (final (code, advice) in [
      ('off', 'Bluetooth is off'),
      ('denied', 'Allow it in the phone settings'),
      ('location', 'Turn on Location'),
      ('unsupported', 'cannot use Bluetooth'),
      ('lost', 'connection was lost'),
    ]) {
      messenger.setMockMethodCallHandler(
        BluetoothPlatform.methods,
        (_) async => throw PlatformException(code: code),
      );
      await expectLater(
        BluetoothPlatform().startScan(),
        throwsA(
          isA<ApiException>().having(
            (e) => e.message,
            'message',
            contains(advice),
          ),
        ),
      );
    }
  });
}
