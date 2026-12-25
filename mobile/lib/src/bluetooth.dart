import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

import 'api.dart';
import 'models.dart';

// The first byte of every Bluetooth value. See docs/NETWORK-SETUP.md.
const _open = 1, _data = 2, _closed = 3;

/// The longest value that Bluetooth allows, whatever the connection offers.
const _longest = 512;

/// The name that a kiosk with this certificate id shows over Bluetooth.
String bluetoothName(String id) {
  final start = base64Decode(id).take(2);
  final code = start.map((byte) => byte.toRadixString(16).padLeft(2, '0'));
  return 'Service Timer ${code.join().toUpperCase()}';
}

/// Splits [bytes] into data values of at most [limit] bytes, and never more
/// than Bluetooth allows. The kind is one of them.
Iterable<Uint8List> bluetoothFrames(List<int> bytes, int limit) sync* {
  final size = (limit < _longest ? limit : _longest) - 1;
  for (var start = 0; start < bytes.length; start += size) {
    final end = start + size;
    yield Uint8List.fromList([
      _data,
      ...bytes.sublist(start, end < bytes.length ? end : bytes.length),
    ]);
  }
}

/// The Bluetooth radio of the phone. It carries bytes and knows nothing about
/// kiosks. The system asks for permission at the first search.
///
/// Events: `{found, name}` for a kiosk nearby, `{data}` for a value from the
/// connected kiosk, and `{lost: true}`.
class BluetoothPlatform {
  static const methods = MethodChannel('servicetimer/bluetooth');
  static const _channel = EventChannel('servicetimer/bluetooth-events');
  late final Stream<Json> events = _channel.receiveBroadcastStream().map(
    (event) => Map<String, dynamic>.from(event as Map),
  );

  Future<void> startScan() => _call('startScan');
  Future<void> stopScan() => _call('stopScan');

  /// Returns how many bytes fit in one value.
  Future<int> connect(String device) async =>
      (await _call<int>('connect', device))!;
  Future<void> write(Uint8List value) => _call('write', value);
  Future<void> disconnect() => _call('disconnect');

  Future<BluetoothLink> open(String device) async {
    final link = BluetoothLink(this, device);
    try {
      await link.start();
    } catch (_) {
      await link.close();
      rethrow;
    }
    return link;
  }

  Future<T?> _call<T>(String method, [Object? argument]) async {
    try {
      return await methods.invokeMethod<T>(method, argument);
    } on PlatformException catch (error) {
      throw ApiException(503, switch (error.code) {
        'off' => 'Bluetooth is off. Turn it on and try again. You can also connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.',
        'denied' => 'Service Timer may not use Bluetooth. Allow it in the phone settings and try again. You can also connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.',
        'location' => 'This Android version finds Bluetooth devices only while Location is on. Turn on Location and try again.',
        'unsupported' => 'This phone cannot use Bluetooth. Connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.',
        _ => bluetoothLost,
      }, code: 'bluetooth');
    }
  }
}

const bluetoothLost =
    'The Bluetooth connection was lost. Stay next to the kiosk and try again.';

/// A listener on this phone that passes bytes to one kiosk over Bluetooth, so
/// the ordinary pinned TLS client can use it. It reads and trusts nothing.
class BluetoothLink {
  BluetoothLink(
    this._platform,
    this._device, {
    this.alive = const Duration(seconds: 20),
  });
  final BluetoothPlatform _platform;
  final String _device;

  /// How often an empty value keeps the kiosk from hanging up. It does that
  /// after a minute of silence, while someone types or waits.
  final Duration alive;
  ServerSocket? _server;
  StreamSubscription<Json>? _events;
  Timer? _alive;
  Socket? _socket;
  // What arrives before the kiosk confirmed a new connection still belongs to
  // the one before it.
  bool _confirmed = false;
  bool _connected = false, _ended = false;
  int _limit = 20;
  Future<void>? _connecting;
  Future<void> _writes = Future.value();

  /// Exists only on this phone and only while the link is open. Never save it.
  Uri get address => _address!;
  Uri? _address;

  Future<void> start() async {
    _events = _platform.events.listen(_received);
    await _connect();
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    _address = Uri(scheme: 'https', host: '127.0.0.1', port: server.port);
    _listen(server);
    _alive = Timer.periodic(alive, (_) {
      if (_connected) unawaited(_send(_socket, [_data]).catchError((_) {}));
    });
  }

  /// iOS can take the listener away while the app is in the background.
  Future<void> resume() async {
    await _server?.close();
    if (_ended) return;
    try {
      _listen(
        await ServerSocket.bind(InternetAddress.loopbackIPv4, address.port),
      );
    } on SocketException {
      // The next request fails and says that the connection was lost.
    }
  }

  void _listen(ServerSocket server) {
    _server = server;
    server.listen((socket) => unawaited(_serve(socket)), onError: (_) {});
  }

  /// Also reconnects after the kiosk was out of range for a moment.
  Future<void> _connect() => _connecting ??= () async {
    _limit = await _platform.connect(_device);
    _connected = true;
  }().whenComplete(() => _connecting = null);

  Future<void> _serve(Socket socket) async {
    // One connection at a time. A new one ends the one before.
    _socket?.destroy();
    _socket = socket;
    _confirmed = false;
    unawaited(socket.done.then<void>((_) {}, onError: (_) {}));
    try {
      if (!_connected) await _connect();
      await _send(socket, [_open]);
      await for (final bytes in socket) {
        for (final frame in bluetoothFrames(bytes, _limit)) {
          await _send(socket, frame);
        }
      }
      await _send(socket, [_closed]);
    } catch (_) {
      // Closing the socket tells the TLS client.
    } finally {
      if (_socket == socket) _socket = null;
      socket.destroy();
    }
  }

  Future<void> _send(Socket? socket, List<int> value) {
    final sent = _writes.then((_) async {
      if (_socket != socket) return;
      if (!_connected) throw const SocketException.closed();
      await _platform
          .write(Uint8List.fromList(value))
          .timeout(
            const Duration(seconds: 10),
            onTimeout: () {
              _received({'lost': true});
              unawaited(_platform.disconnect().catchError((_) {}));
              throw const SocketException.closed();
            },
          );
      if (value.first == _open && _socket == socket) _confirmed = true;
    });
    _writes = sent.catchError((_) {});
    return sent;
  }

  void _received(Json event) {
    final socket = _socket;
    if (event['lost'] == true) {
      _connected = false;
      _socket = null;
      socket?.destroy();
      return;
    }
    final value = event['data'];
    if (value is! Uint8List || value.isEmpty || socket == null || !_confirmed) {
      return;
    }
    if (value.first == _data) {
      socket.add(Uint8List.sublistView(value, 1));
    } else if (value.first == _closed) {
      _socket = null;
      unawaited(socket.flush().catchError((_) {}).whenComplete(socket.destroy));
    }
  }

  Future<void> close() async {
    _ended = true;
    _alive?.cancel();
    _socket?.destroy();
    _socket = null;
    await _events?.cancel();
    await _server?.close();
    await _platform.disconnect().catchError((_) {});
  }
}
