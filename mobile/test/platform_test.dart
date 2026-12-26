import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/platform.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('partially damaged storage preserves readable kiosk records', () async {
    const channel = MethodChannel('servicetimer/device');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'load') {
        return jsonEncode([
          {
            'id': 'synthetic',
            'name': 'Kiosk',
            'address': 'https://kiosk.local',
            'cookie': null,
          },
          {
            'id': 'bad',
            'name': 'Invalid address',
            'address': 'http://bad.local',
          },
        ]);
      }
      fail('Unexpected native operation: ${call.method}');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await expectLater(
      NativeDevicePlatform().load(),
      throwsA(
        isA<StorageReadException>().having(
          (e) => e.recovered.single.id,
          'recovered kiosk',
          'synthetic',
        ),
      ),
    );
  });
}
