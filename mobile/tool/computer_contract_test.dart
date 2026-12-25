import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';
import 'package:servicetimer/src/production.dart';

import '../test/operator_test.dart' show FakeOperatorPlatform, TestDevice;
import '../test/pco_sign_in_test.dart' show callback;

void main() {
  for (final target in ['computer', 'hotspot', 'tv']) {
    final hotspot = target == 'hotspot';
    final tv = target == 'tv';
    test('phone to $target over pinned TLS', () async {
      final server = await Process.start('node', [
        'tool/computer_fixture.js',
        if (hotspot) '--hotspot',
        if (tv) '--tv',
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
        Uri.http('127.0.0.1:${ports['display']}', '/api/display'),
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
      PcoSignIn browser(String code) => PcoSignIn(
        openSession: (uri) async =>
            (await callback(uri.queryParameters['state']!, code)).$2!,
      );
      final c = TimerController(
        api,
        device,
        operatorSettings: OperatorSettings(platform: FakeOperatorPlatform()),
        pcoSignIn: browser('synthetic-code'),
      );
      addTearDown(c.dispose);
      await c.initialize();
      await c.connectSetupLocator(locator);
      expect(c.setupRequired, isTrue, reason: c.message);
      await c.login('Fixture', 'synthetic-password');
      expect(c.page, Page.timer, reason: c.message);
      expect(c.setupHotspot, hotspot);
      if (hotspot) {
        // There is no internet to sign in with until the kiosk changes networks.
        expect(c.takePcoSignIn(), isFalse);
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
      // The scan makes sign-in due, once, on every kind of kiosk.
      expect(c.takePcoSignIn(), isTrue);
      expect(c.takePcoSignIn(), isFalse);
      expect(await c.connectPlanningCenter(), isTrue, reason: c.message);

      // Another phone opens the kiosk with only a Planning Center account.
      Future<TimerController> second(String code) async {
        final paired = await api.inspect(address, 'Fixture');
        final member = TimerController(
          api,
          TestDevice(paired)
            ..records = [
              SavedKiosk(id: paired.id, name: 'Fixture', address: address),
            ]
            ..account = const PcoPerson(
              id: '502',
              name: 'Robin Example',
              organizationId: '77',
            ).toJson(),
          operatorSettings: OperatorSettings(platform: FakeOperatorPlatform()),
          pcoSignIn: browser(code),
        );
        addTearDown(member.dispose);
        await member.initialize();
        await member.select(paired);
        return member;
      }

      if (tv) {
        // The TV fixture knows one person: whoever connected the kiosk.
        final connector = await second('synthetic-code');
        expect(connector.page, Page.timer, reason: connector.message);
        expect(connector.canAdminister, isTrue);
      } else {
        final member = await second('member-code');
        expect(member.page, Page.timer, reason: member.message);
        expect(member.role, 'operator');
        final stranger = await second('stranger-code');
        expect(stranger.page, Page.login);
        expect(stranger.message, contains('another church'));
      }
      final plans = await c.importablePlans();
      expect(plans, isNotEmpty, reason: c.message);
      await c.importPlan(tv ? '12' : '90197325');
      final id = c.services.single['id'] as String;
      final preview = await c.previewPlan(id);
      expect(preview?.hash, isNotNull, reason: c.message);
      await c.command('load', {'id': id, 'planHash': preview!.hash});
      expect(c.timer?.items, isNotEmpty, reason: c.message);
      await c.command('start');
      expect(c.timer?.running, isTrue, reason: c.message);
      expect(await c.disconnectPlanningCenter(), isTrue);
      expect(c.timer?.running, isTrue);
    });
  }
}
