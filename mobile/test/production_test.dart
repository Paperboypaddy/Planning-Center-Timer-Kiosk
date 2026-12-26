import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' hide Page;
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/demo.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/production.dart';

import 'operator_test.dart' show FakeOperatorPlatform, TestDevice;

class NativeFixture extends ProductionPlatform {
  final List<Json?> watches = [], activities = [];
  final Map<String, ServiceReminder> alarms = {};
  bool allowed = true;
  @override
  Future<bool> requestNotifications() async => allowed;
  @override
  Future<bool> requestLiveActivity() async => allowed;
  @override
  Future<void> scheduleReminder(ServiceReminder reminder) async {
    alarms[reminder.id] = reminder;
  }

  @override
  Future<void> cancelReminder(String id) async {
    alarms.remove(id);
  }

  @override
  Future<void> updateCompanion(Json? snapshot) async {
    watches.add(snapshot);
  }

  @override
  Future<void> updateLiveActivity(Json? snapshot) async {
    activities.add(snapshot);
  }
}

class ProductionApi implements KioskApi {
  final one = Kiosk(
    name: 'Hall A',
    address: Uri.parse('https://hall-a.local'),
    der: Uint8List.fromList([1, 2, 3]),
  );
  final two = Kiosk(
    name: 'Hall B',
    address: Uri.parse('https://hall-b.local'),
    der: Uint8List.fromList([4, 5, 6]),
  );
  final List<(String, String, String?, Json?)> requests = [];
  String role = 'operator';
  int rev = 0, remaining = 60000;
  bool held = false;
  String? cue;
  bool replaceSecond = false, needsSetup = false;
  @override
  Future<Kiosk> inspect(Uri address, String name) async =>
      address == one.address
      ? one
      : replaceSecond
      ? one
      : two;
  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    requests.add((kiosk.id, path, cookie, body));
    if (path == 'auth/status' && needsSetup) {
      return const ApiResult({
        'authenticated': false,
        'setupRequired': true,
        'setupTokenRequired': true,
      }, null);
    }
    if (path == 'auth/setup' && needsSetup) {
      needsSetup = false;
      return const ApiResult({
        'authenticated': true,
        'account': {'username': 'Owner', 'role': 'admin'},
      }, 'new-session');
    }
    if (path == 'auth/status') {
      return ApiResult({
        'authenticated': true,
        'setupRequired': false,
        'account': {'username': 'Operator', 'role': role},
      }, null);
    }
    if (path == 'state') {
      return const ApiResult({
        'services': [
          {'id': 'plan', 'name': 'Sunday'},
        ],
        'capabilities': {'productionSuite': 1},
      }, null);
    }
    if (path == 'timer/plan') {
      return const ApiResult({
        'id': 'plan',
        'name': 'Sunday',
        'planHash': 'hash',
        'changed': true,
        'items': [
          {'title': 'Welcome', 'seconds': 97},
        ],
        'times': [],
      }, null);
    }
    if (path == 'timer') {
      if (body != null) {
        rev++;
        switch (body['action']) {
          case 'duration':
            remaining = (body['seconds'] as int) * 1000;
          case 'hold':
            held = true;
          case 'releaseHold':
            held = false;
          case 'cue':
            cue = body['text'] as String;
          case 'adjust':
            remaining += (body['seconds'] as int) * 1000;
        }
      }
      return ApiResult({
        'revision': 'r$rev',
        'index': 0,
        'remaining': remaining,
        'deadline': null,
        'now': 0,
        'name': kiosk.name,
        'items': [
          {'title': 'Welcome', 'seconds': 60},
          {'title': 'Message', 'seconds': 120},
        ],
        'hold': held ? {'at': 0} : null,
        'cue': cue == null ? null : {'text': cue},
        'account': {'username': 'Operator', 'role': role},
        'capabilities': {'productionSuite': 1},
        'connected': true,
        'warning': 30,
      }, null);
    }
    return const ApiResult({}, null);
  }
}

void main() {
  test(
    'timing mode is visible on supported remote and companion snapshots',
    () {
      final timer = TimerSnapshot({
        'revision': 'r1',
        'index': 0,
        'items': [
          {'title': 'Welcome', 'seconds': 180},
        ],
        'now': 100000,
        'deadline': 160000,
        'timingMode': 'schedule',
        'capabilities': {'productionSuite': 1, 'timingModes': 1},
      });
      expect(timer.supportsTimingModes, true);
      expect(timer.anchoredTiming, true);
      expect(timer.timingModeLabel, 'End item on time');
      final snapshot = displaySnapshot(
        timer,
        identity: 'kiosk',
        kioskName: 'Hall',
        controlsEnabled: true,
        now: DateTime.fromMillisecondsSinceEpoch(100000),
        synchronizedAt: null,
      );
      expect(snapshot['timingMode'], 'End item on time');
      expect(snapshot.containsKey('titleLabel'), isFalse);
      final legacy = TimerSnapshot({'items': []});
      expect(legacy.supportsTimingModes, false);
      expect(legacy.timingModeLabel, 'Full item length');
    },
  );

  test('only generated countdown titles are localized on companions', () {
    Json snapshot(int index) => displaySnapshot(
      TimerSnapshot({
        'index': index,
        'items': [
          {'title': 'Service complete'},
          {'seconds': 30},
        ],
      }),
      identity: 'test',
      kioskName: 'Next',
      controlsEnabled: false,
      now: DateTime.utc(2026),
      synchronizedAt: null,
    );
    expect(snapshot(-1)['titleLabel'], isTrue);
    expect(snapshot(0).containsKey('titleLabel'), isFalse);
    expect(snapshot(1)['titleLabel'], isTrue);
    expect(snapshot(2)['titleLabel'], isTrue);
    expect(snapshot(0)['title'], snapshot(2)['title']);
    expect(snapshot(0)['kioskName'], 'Next');
  });

  testWidgets('production keyboard playback and hold respect control lock', (
    tester,
  ) async {
    final api = ProductionApi();
    final settings = OperatorSettings(
      platform: FakeOperatorPlatform(),
      productionPlatform: NativeFixture(),
    );
    final controller = TimerController(
      api,
      TestDevice(api.one),
      operatorSettings: settings,
    );
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pumpAndSettle();
    await controller.select(api.one);
    await tester.pumpAndSettle();
    expect(controller.page, Page.timer);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await tester.pumpAndSettle();
    expect(
      api.requests.any((request) => request.$4?['action'] == 'start'),
      true,
    );
    await settings.setControlsLocked(true);
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(controller.timer!.held, false);
    await settings.setControlsLocked(false);
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(controller.timer!.held, true);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
  test('QR locator verifies identity before any authenticated request; dashboard maintains distinct sessions', () async {
    final api = ProductionApi();
    final device = TestDevice(api.one);
    device.records.add(
      SavedKiosk(
        id: api.two.id,
        name: api.two.name,
        address: api.two.address,
        cookie: 'second-session',
      ),
    );
    final c = TimerController(
      api,
      device,
      operatorSettings: OperatorSettings(platform: FakeOperatorPlatform()),
    );
    addTearDown(c.dispose);
    await c.initialize();
    final locator = PairingLocator.parse(
      'servicetimer://pair?address=${Uri.encodeQueryComponent(api.two.address.toString())}&id=${Uri.encodeQueryComponent(api.two.id)}',
    );
    expect((await c.verifyPairingLocator(locator))?.id, api.two.id);
    expect(
      () => PairingLocator.parse('https://example.com'),
      throwsFormatException,
    );
    expect(
      () => PairingLocator.parse(
        'servicetimer://pair?address=http://hall.local&id=${Uri.encodeQueryComponent(api.two.id)}',
      ),
      throwsFormatException,
    );
    final cards = await c.refreshDashboard();
    expect(cards.length, 2);
    expect(cards.every((card) => card.online), true);
    expect(
      api.requests.where((r) => r.$2 == 'timer').map((r) => r.$3).toSet(),
      {'synthetic', 'second-session'},
    );
    api.replaceSecond = true;
    api.requests.clear();
    expect(await c.verifyPairingLocator(locator), isNull);
    final after = await c.refreshDashboard();
    expect(
      after.singleWhere((row) => row.id == api.two.id).error,
      'Identity changed',
    );
    expect(api.requests.where((r) => r.$3 == 'second-session'), isEmpty);
  });
  test(
    'first-run QR carries a transient setup token only to the pinned TV',
    () async {
      final api = ProductionApi()..needsSetup = true;
      final c = TimerController(
        api,
        TestDevice(api.one),
        operatorSettings: OperatorSettings(platform: FakeOperatorPlatform()),
      );
      addTearDown(c.dispose);
      await c.initialize();
      await c.select(api.one);
      expect(c.page, Page.kiosks);
      expect(c.message, contains('Scan the QR'));
      final token = List.filled(43, 'A').join();
      final uri = Uri(
        scheme: 'servicetimer',
        host: 'pair',
        queryParameters: {
          'address': api.two.address.toString(),
          'id': api.two.id,
          'setupToken': token,
        },
      );
      final locator = PairingLocator.parse(uri.toString());
      api.replaceSecond = true;
      await c.connectSetupLocator(locator);
      expect(api.requests.where((r) => r.$1 == api.two.id), isEmpty);
      expect(c.saved.containsKey(api.two.id), isFalse);
      api.replaceSecond = false;
      await c.connectSetupLocator(locator);
      expect(c.page, Page.login);
      expect(c.setupRequired, isTrue);
      expect(c.saved.containsKey(api.two.id), isFalse);
      expect(api.requests.where((r) => r.$2.startsWith('pairing/')), isEmpty);
      await c.login('Owner', 'synthetic-password');
      expect(c.page, Page.timer);
      final setup = api.requests.singleWhere((r) => r.$2 == 'auth/setup');
      expect(setup.$1, api.two.id);
      expect(setup.$3, isNull);
      expect(setup.$4?['setupToken'], token);
      expect(c.saved[api.two.id]?.cookie, 'new-session');
      expect(
        jsonEncode(c.saved.values.map((v) => v.toJson()).toList()),
        isNot(contains(token)),
      );
      expect(
        () => PairingLocator.parse(
          uri
              .replace(
                queryParameters: {
                  ...uri.queryParameters,
                  'setupToken': 'short',
                },
              )
              .toString(),
        ),
        throwsFormatException,
      );
    },
  );

  test('production role, exact durations, hold and watch guard route real commands', () async {
    final api = ProductionApi();
    final native = NativeFixture();
    final settings = OperatorSettings(
      platform: FakeOperatorPlatform(),
      productionPlatform: native,
    );
    final c = TimerController(
      api,
      TestDevice(api.one),
      operatorSettings: settings,
    );
    addTearDown(c.dispose);
    await c.initialize();
    await c.select(api.one);
    expect(c.supportsProduction, true);
    expect(c.canOperate, true);
    final plan = await c.previewPlan('plan');
    expect(plan?.changed, true);
    await settings.setCompanionEnabled(true);
    await settings.setLiveActivity(true);
    await c.command('duration', {'seconds': 37});
    expect(c.timer!.remaining(), 37000);
    await c.adjustTime(-7);
    expect(c.timer!.remaining(), 30000);
    final current = c.timer!;
    expect(
      (await c.companionCommand({
        'identity': api.two.id,
        'revision': current.revision,
        'index': 0,
        'action': 'start',
      }))['ok'],
      false,
    );
    expect(
      (await c.companionCommand({
        'identity': api.one.id,
        'revision': 'stale',
        'index': 0,
        'action': 'start',
      }))['ok'],
      false,
    );
    expect(
      (await c.companionCommand({
        'identity': api.one.id,
        'revision': current.revision,
        'index': 0,
        'action': 'start',
      }))['ok'],
      true,
    );
    await c.command('hold');
    expect(c.timer!.held, true);
    final count = api.requests.length;
    await c.command('start');
    expect(api.requests.length, count);
    await c.command('cue', {'text': 'Stand by'});
    expect(c.timer!.stageCue, 'Stand by');
    await c.command('releaseHold');
    expect(c.timer!.held, false);
    await Future<void>.delayed(Duration.zero);
    expect(
      native.watches.whereType<Json>().last.toString(),
      isNot(contains('synthetic')),
    );
    expect(native.activities.whereType<Json>().isNotEmpty, true);
    api.role = 'viewer';
    await c.retryConnection();
    expect(c.canOperate, false);
    final before = api.requests.length;
    await c.command('duration', {'seconds': 15});
    expect(api.requests.length, before);
    expect(
      await c.saveOperator(
        username: 'new',
        role: 'admin',
        password: 'synthetic-test',
      ),
      false,
    );
    expect(await c.setAccess('502', 'admin'), false);
    api.role = 'admin';
    await c.retryConnection();
    expect(await c.setAccess('502', 'viewer'), true);
    expect(await c.setAccess(null, 'none'), true);
    expect(
      api.requests
          .where((r) => r.$2.startsWith('operators/'))
          .map((r) => [r.$2, r.$4]),
      [
        [
          'operators/people',
          {'id': '502', 'role': 'viewer'},
        ],
        [
          'operators/new-people',
          {'role': 'none'},
        ],
      ],
    );
  });
  test(
    'imported plan runs in an isolated rehearsal with exact seconds and hold',
    () async {
      final settings = OperatorSettings(
        platform: FakeOperatorPlatform(),
        productionPlatform: NativeFixture(),
      );
      final plan = PlanPreview({
        'id': 'real-plan',
        'name': 'Imported service',
        'items': [
          {'title': 'Prayer', 'seconds': 93},
          {'title': 'Talk', 'seconds': 120},
        ],
        'times': [],
      });
      final rehearsal = createDemoController(settings: settings, plan: plan);
      addTearDown(rehearsal.dispose);
      await rehearsal.initialize();
      expect(rehearsal.rehearsalMode, true);
      expect(rehearsal.timer!.name, 'Imported service');
      expect(rehearsal.timer!.remaining(), 93000);
      await rehearsal.command('duration', {'seconds': 41});
      expect(rehearsal.timer!.remaining(), 41000);
      await rehearsal.command('hold');
      expect(rehearsal.timer!.held, true);
      await rehearsal.command('releaseHold');
      await rehearsal.adjustTime(-9);
      expect(rehearsal.timer!.remaining(), 32000);
      expect(await rehearsal.refreshDashboard(), isEmpty);
      expect(await rehearsal.previewPlan('real-plan'), isNull);
    },
  );
  test('layout, labels, reminders and credential-free diagnostics persist through preferences', () async {
    final platform = FakeOperatorPlatform(), native = NativeFixture();
    final settings = OperatorSettings(
      platform: platform,
      productionPlatform: native,
    );
    await settings.initialize();
    await settings.setKioskLabel(
      'kiosk',
      const KioskLabel(name: 'Main auditorium', group: 'Downtown'),
    );
    await settings.setControlLayout(
      [ControlPanel.order, ControlPanel.adjustments],
      {ControlPanel.scheduling, ControlPanel.production},
    );
    final reminder = ServiceReminder(
      id: 'test',
      title: 'Sunday',
      fireAt: DateTime.now().add(const Duration(hours: 1)),
    );
    expect(await settings.addReminder(reminder), true);
    expect(native.alarms.keys, ['test']);
    final stored = OperatorSettings(
      platform: platform,
      productionPlatform: native,
    );
    await stored.initialize();
    expect(stored.kioskName('kiosk', 'Default'), 'Main auditorium');
    expect(stored.kioskGroup('kiosk'), 'Downtown');
    expect(stored.controlPanels.first, ControlPanel.order);
    expect(stored.hiddenPanels, {ControlPanel.scheduling});
    expect(stored.reminders.single.title, 'Sunday');
    await stored.cancelReminder('test');
    expect(native.alarms, isEmpty);
    final report = jsonDecode(
      redactedDiagnosticReport(
        {
          'quality': 'good',
          'latencyMs': 42,
          'session': 'secret',
          'address': 'private',
        },
        monitoredKiosks: 2,
        companionEnabled: true,
        liveActivityEnabled: false,
      ),
    );
    expect(report['diagnostics'], {'quality': 'good', 'latencyMs': 42});
  });
}
