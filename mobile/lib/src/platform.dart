import 'dart:convert';

import 'package:flutter/services.dart';

import 'models.dart';

class StorageReadException implements Exception {
  const StorageReadException(this.recovered);
  final List<SavedKiosk> recovered;
}

abstract interface class DevicePlatform {
  Stream<Json> get discoveries;
  Future<void> startDiscovery();
  Future<void> stopDiscovery();
  Future<List<SavedKiosk>> load();
  Future<void> save(List<SavedKiosk> kiosks);
  Future<void> recover(List<SavedKiosk> kiosks);
  Future<void> keepAwake(bool enabled);
}

class NativeDevicePlatform implements DevicePlatform {
  static const _methods = MethodChannel('servicetimer/device');
  static const _events = EventChannel('servicetimer/discovery');
  @override
  Stream<Json> get discoveries => _events.receiveBroadcastStream().map(
    (event) => Map<String, dynamic>.from(event as Map),
  );
  @override
  Future<void> startDiscovery() =>
      _methods.invokeMethod<void>('startDiscovery');
  @override
  Future<void> stopDiscovery() => _methods.invokeMethod<void>('stopDiscovery');
  @override
  Future<void> keepAwake(bool enabled) =>
      _methods.invokeMethod<void>('keepAwake', enabled);
  @override
  Future<List<SavedKiosk>> load() async {
    final raw = await _methods.invokeMethod<String>('load');
    if (raw == null) return [];
    final decoded = jsonDecode(raw);
    if (decoded is! List) throw const FormatException('Invalid kiosk store');
    final recovered = <SavedKiosk>[];
    var damaged = false;
    for (final entry in decoded) {
      try {
        recovered.add(
          SavedKiosk.fromJson(Map<String, dynamic>.from(entry as Map)),
        );
      } catch (_) {
        damaged = true;
      }
    }
    if (damaged) throw StorageReadException(recovered);
    return recovered;
  }

  @override
  Future<void> recover(List<SavedKiosk> kiosks) => _methods.invokeMethod<void>(
    'recover',
    jsonEncode(kiosks.map((k) => k.toJson()).toList()),
  );
  @override
  Future<void> save(List<SavedKiosk> kiosks) => _methods.invokeMethod<void>(
    'save',
    jsonEncode(kiosks.map((k) => k.toJson()).toList()),
  );
}
