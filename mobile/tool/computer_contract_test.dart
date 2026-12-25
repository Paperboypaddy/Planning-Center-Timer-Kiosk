import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/bluetooth.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';
import 'package:servicetimer/src/production.dart';

import '../test/bluetooth_test.dart' show Radio;
import '../test/operator_test.dart' show FakeOperatorPlatform, TestDevice;
import '../test/pco_sign_in_test.dart' show callback;

final _setupWifi = Uri.parse('https://10.42.0.1:8443');
final _building = Uri.parse('https://192.0.2.4:8443');

/// The networks around the fixture, which listens on this computer only. Its
/// setup Wi-Fi answers while it is open, and the building's network answers a
/// phone that joined it.
class FixtureApi extends HttpsKioskApi {
  FixtureApi(this.screen, this.ports);
  final Future<Map> Function() screen;
  final Map ports;
  bool joined = false;

  Future<Uri> _route(Uri address) async {
    var open = address != _building || joined;
    if (address == _setupWifi) {
      final network = (await screen())['network'] as Map?;
      open = network != null && network['hotspot'] != null;
    }
    if (!open) throw const SocketException('This phone is not on it.');
    final port = {_setupWifi: 'beside', _building: 'phone'}[address];
    return port == null
        ? address
        : Uri.parse('https://127.0.0.1:${ports[port]}');
  }

  @override
  Future<Kiosk> inspect(Uri address, String name) async {
    final kiosk = await super.inspect(await _route(address), name);
    return Kiosk(name: name, address: address, der: kiosk.der);
  }

  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async => super.request(
    Kiosk(
      name: kiosk.name,
      address: await _route(kiosk.address),
      der: kiosk.der,
    ),
    path,
    body: body,
    cookie: cookie,
    networkToken: networkToken,
  );
}

Future<void> until(TimerController c, bool Function() done) async {
  for (var i = 0; i < 600 && !(done() && !c.busy); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 50));
  }
  expect(done(), isTrue, reason: '${c.page} ${c.networkStep} ${c.message}');
}

/// Gives the kiosk its Wi-Fi, first with a wrong password.
Future<void> joinWifi(TimerController c, FixtureApi api) async {
  expect(c.page, Page.network, reason: c.message);
  expect(c.network!.online, isFalse);
  expect(c.network!.networks.map((wifi) => (wifi.ssid, wifi.secured)), [
    ('Fixture Hall', true),
    ('Guests', false),
  ]);
  await c.joinNetwork('Fixture Hall', 'wrong-password');
  // The setup Wi-Fi closes, comes back and then says why.
  await until(c, () => c.message != null);
  expect(c.message, 'Wrong Wi-Fi password.');
  expect(c.networkStep, NetworkStep.choose);
  await c.joinNetwork('Fixture Hall', 'test-venue-password');
  if (!c.overBluetooth) {
    expect(c.networkStep, NetworkStep.handover, reason: c.message);
    api.joined = true;
    c.manualAddress('$_building');
  }
  await until(c, () => c.networkStep == NetworkStep.joined);
}

void main() {
  for (final target in [
    'computer',
    'tv',
    'bluetooth',
    'hotspot',
    'bluetooth headless',
    'hotspot headless',
  ]) {
    final offline = target.contains('bluetooth') || target.contains('hotspot');
    final headless = target.contains('headless');
    final tv = target == 'tv';
    test('phone to $target over pinned TLS', () async {
      final server = await Process.start('node', [
        'tool/computer_fixture.js',
        if (target != 'computer')
          for (final option in target.split(' ')) '--$option',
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
      Future<Map> screen() async {
        final response = await (await http.getUrl(
          Uri.http('127.0.0.1:${ports['display']}', '/api/display'),
        )).close();
        return jsonDecode(await response.transform(utf8.decoder).join()) as Map;
      }

      final scanned = PairingLocator.parse(
        (await screen())['locator'] as String,
      );
      final address = Uri.parse('https://127.0.0.1:${ports['phone']}');
      // Map the fixture's advertised LAN endpoints to its loopback-only listener.
      final locator = PairingLocator(scanned.id, [
        address,
      ], setupToken: scanned.setupToken);
      final api = FixtureApi(screen, ports);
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
        bluetooth: Radio(
          offline ? ports['beside'] as int : 0,
          name: target.contains('bluetooth') ? bluetoothName(scanned.id) : null,
        ),
      );
      addTearDown(c.dispose);
      await c.initialize();
      if (offline) {
        if (headless) {
          await c.findNearby();
          await until(c, () => c.nearby.isNotEmpty);
          expect(c.nearby.single.name, bluetoothName(scanned.id));
          await c.openNearby(c.nearby.single);
          if (!c.overBluetooth) {
            // There the administrator comes first.
            expect(c.setupRequired, isTrue, reason: c.message);
            await c.login('Fixture', 'synthetic-password');
          }
        } else {
          expect(scanned.addresses, [if (!scanned.bluetooth) _setupWifi]);
          expect(await c.openScan(scanned), isNull);
        }
        await joinWifi(c, api);
        final next = (await c.finishNetwork())!;
        if (next.setupToken != null || c.claiming) {
          await c.connectSetupLocator(next);
        } else {
          await c.select((await c.verifyPairingLocator(next))!, scanned: true);
        }
      } else {
        await c.connectSetupLocator(locator);
      }
      if (c.page != Page.timer) {
        expect(c.setupRequired, isTrue, reason: c.message);
        await c.login('Fixture', 'synthetic-password');
      }
      expect(c.page, Page.timer, reason: c.message);
      if (offline) {
        // This phone never joined the building's network in the Bluetooth cases.
        expect(c.overBluetooth, target.contains('bluetooth'));
        expect(device.records.single.address, _building);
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
