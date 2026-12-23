import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/pco_sign_in.dart';
import 'package:servicetimer/src/production.dart';

import '../test/operator_test.dart' show FakeOperatorPlatform, TestDevice;
import '../test/pco_sign_in_test.dart' show callback;

void main() {
  for (final hotspot in [false, true]) {
    test(
      'phone to computer over pinned TLS, hotspot handover = $hotspot',
      () async {
        final server = await Process.start('node', [
          'tool/computer_fixture.js',
          if (hotspot) '--hotspot',
        ]);
        addTearDown(() async {
          await server.stdin.close();
          await server.exitCode.timeout(
            const Duration(seconds: 5),
            onTimeout: () {
              server.kill();
              return -1;
            },
          );
        });
        final ports = jsonDecode(
          await server.stdout
              .transform(utf8.decoder)
              .transform(const LineSplitter())
              .first
              .timeout(const Duration(seconds: 10)),
        ) as Map;
        final http = HttpClient();
        addTearDown(() => http.close(force: true));
        final response = await (await http.getUrl(
          Uri.http('127.0.0.1:${ports['display']}', '/api/pairing/qr'),
        )).close();
        final data =
            jsonDecode(await response.transform(utf8.decoder).join()) as Map;
        final scanned = PairingLocator.parse(data['locator'] as String);
        final address = Uri.parse('https://127.0.0.1:${ports['phone']}');
        // Map the fixture's advertised LAN endpoints to its loopback-only listener.
        final locator = PairingLocator(scanned.id, [
          address,
        ], setupToken: scanned.setupToken);
        final api = HttpsKioskApi();
        final device = TestDevice(await api.inspect(address, 'Fixture'))
          ..records.clear();
        final c = TimerController(
          api,
          device,
          operatorSettings: OperatorSettings(platform: FakeOperatorPlatform()),
          pcoSignIn: PcoSignIn(
            openSession: (uri) async {
              final result = await callback(
                uri.queryParameters['state']!,
                'synthetic-code',
              );
              return result.$2!;
            },
          ),
        );
        addTearDown(c.dispose);
        await c.initialize();
        await c.connectSetupLocator(locator);
        expect(c.setupRequired, isTrue, reason: c.message);
        await c.login('Fixture', 'synthetic-password');
        expect(c.page, Page.timer, reason: c.message);
        expect(c.setupHotspot, hotspot);
        if (hotspot) {
          final kiosk = c.selected!;
          expect(
            await c.joinVenueWifi(
              kiosk.id,
              'Fixture Hall',
              'test-venue-password',
            ),
            isTrue,
            reason: c.message,
          );
          expect(device.records.single.id, kiosk.id);
          await c.select(kiosk);
          expect(c.page, Page.timer, reason: c.message);
          expect(c.setupHotspot, isFalse);
        }
        expect(c.supportsPcoSignIn, isTrue);
        expect(await c.connectPlanningCenter(), isTrue, reason: c.message);
        final plans = await c.importablePlans();
        expect(plans, isNotEmpty, reason: c.message);
        await c.importPlan('90197325');
        final id = c.services.single['id'] as String;
        final preview = await c.previewPlan(id);
        expect(preview?.hash, isNotNull, reason: c.message);
        await c.command('load', {'id': id, 'planHash': preview!.hash});
        expect(c.timer?.items, isNotEmpty, reason: c.message);
        await c.command('start');
        expect(c.timer?.running, isTrue, reason: c.message);
        expect(await c.disconnectPlanningCenter(), isTrue);
        expect(c.timer?.running, isTrue);
      },
    );
  }
}
