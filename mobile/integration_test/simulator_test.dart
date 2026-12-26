import 'package:flutter/widgets.dart';

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart' as app;
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/platform.dart';

const address = String.fromEnvironment(
  'TIMER_SMOKE_ADDRESS',
  defaultValue: '127.0.0.1:18443',
);

const captureProduction = bool.fromEnvironment('CAPTURE_PRODUCTION');

const verifyLegacyMigration = bool.fromEnvironment('VERIFY_LEGACY_MIGRATION');

Future<void> waitUntil(WidgetTester tester, bool Function() condition) async {
  final deadline = DateTime.now().add(const Duration(seconds: 15));
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for the simulator state.');
    }
    await tester.pump(const Duration(milliseconds: 100));
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('real kiosk API and native secure storage', (tester) async {
    final device = NativeDevicePlatform();
    final controller = app.TimerController(HttpsKioskApi(), device);
    final kiosk = await HttpsKioskApi().inspect(
      kioskAddress(address),
      'Synthetic kiosk',
    );
    if (verifyLegacyMigration) {
      final migrated = (await device.load()).singleWhere(
        (entry) => entry.id == kiosk.id,
      );
      expect(migrated.name, 'Synthetic legacy kiosk');
      expect(migrated.address, kioskAddress(address));
      expect(migrated.cookie, 'kiosk_session=synthetic_legacy_session');
    }
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    await waitUntil(
      tester,
      () => controller.page == app.Page.welcome || controller.scanning,
    );
    if (controller.page == app.Page.welcome) {
      await controller.continueLocal();
      expect(await device.loadAccount(), isEmpty);
    }
    await waitUntil(tester, () => controller.scanning);
    // Remove only the synthetic test identity if a previous run left it paired.
    if (controller.saved.containsKey(kiosk.id)) {
      await controller.forget(kiosk.id);
    }
    controller.manualAddress(address);
    await waitUntil(tester, () => controller.online.containsKey(kiosk.id));
    expect(find.text('Choose a kiosk'), findsOneWidget);
    final prompt = await controller.beginPair(controller.online[kiosk.id]!);
    expect(prompt, isNotNull);
    expect(prompt!.symbols.split(' ').length, 5);
    await Future<void>.delayed(const Duration(milliseconds: 350));
    await controller.finishPair(prompt, true);
    expect(controller.message, isNull);
    expect(controller.page, app.Page.login);
    await controller.login('simulator-admin', 'synthetic-password');
    expect(controller.message, isNull);
    expect(controller.page, app.Page.timer);
    expect(
      (await device.load()).singleWhere((entry) => entry.id == kiosk.id).cookie,
      startsWith('kiosk_session='),
    );

    final secureSnapshot = await device.load();
    await device.recover(secureSnapshot);
    expect(
      (await device.load()).singleWhere((entry) => entry.id == kiosk.id).cookie,
      startsWith('kiosk_session='),
    );

    final plans = await controller.importablePlans();
    expect(controller.message, isNull);
    if (plans!.isNotEmpty) {
      await controller.importPlan(plans.single['id'].toString());
    }
    expect(controller.services.single['name'], contains('Sunday service'));
    final serviceId = controller.services.single['id'].toString();
    final preview = await controller.previewPlan(serviceId);
    expect(preview?.hash, isNotEmpty);
    expect(preview?.items.length, 2);
    await controller.command('load', {
      'id': serviceId,
      'planHash': preview!.hash,
    });
    expect(controller.timer!.title, 'Welcome');
    final prefs = controller.operatorSettings;
    await prefs.setCompanionEnabled(true);
    if (Platform.isIOS) {
      await prefs.setLiveActivity(true);
    }
    if (captureProduction) {
      await controller.command('start');
      debugPrint('PRODUCTION_CAPTURE_READY');
      await waitUntil(tester, () => controller.timer!.running);
      await Future<void>.delayed(const Duration(seconds: 15));
      await tester.pump();
    }
    if (!controller.timer!.running) await controller.command('start');
    expect(controller.timer!.running, true);
    await controller.adjustTime(120);
    expect(controller.timer!.remaining(), greaterThan(160000));
    await controller.operatorSettings.setControlsLocked(true);
    await controller.command('pause');
    expect(controller.timer!.running, true);
    await controller.operatorSettings.setControlsLocked(false);
    await controller.command('pause');
    expect(controller.timer!.running, false);
    await controller.command('duration', {'seconds': 37});
    expect(controller.timer!.remaining(), 37000);
    await controller.adjustTime(-7);
    expect(controller.timer!.remaining(), 30000);
    await controller.command('hold');
    expect(controller.timer!.held, true);
    await controller.command('cue', {'text': 'Synthetic stage cue'});
    expect(controller.timer!.stageCue, 'Synthetic stage cue');
    await controller.command('releaseHold');
    expect(controller.timer!.held, false);
    expect(controller.timer!.running, false);
    await controller.command('clearCue');
    expect(controller.timer!.stageCue, isNull);
    await controller.command('duration', {'seconds': 42});
    expect(controller.timer!.canUndo, true);
    await controller.command('undo');
    expect(controller.timer!.remaining(), 30000);
    expect(controller.timer!.lastAction?['action'], 'undo');
    final events = await controller.productionRead('timer/events');
    expect(events?['events'], isNotEmpty);
    expect(
      controller.diagnosticReport(),
      isNot(contains('synthetic-password')),
    );
    expect((await controller.previewPlan(serviceId))?.changed, false);
    await controller.command('jump', {'index': 1});
    expect(controller.timer!.title, 'Message');
    await controller.command('settings', {'seconds': 30, 'showNext': false});
    expect(controller.timer!.warning, 30);
    expect(controller.timer!.showNext, false);
    await controller.command('schedule', {'timeId': 't1'});
    expect(controller.timer!.scheduled, true);
    expect(controller.timer!.variance, isNotNull);
    await controller.command('display');
    expect(controller.message, isNull);
    await controller.lifecycle(false);
    await controller.lifecycle(true);
    await waitUntil(tester, () => !controller.reconnecting);
    await controller.idle();
    expect(controller.timer!.items, isEmpty);
    final history = await controller.productionRead('timer/history');
    expect(history?['runs'], isNotEmpty);
    await prefs.setCompanionEnabled(false);
    await prefs.setLiveActivity(false);
    await controller.logout();
    expect(controller.page, app.Page.login);
    expect(
      (await device.load()).singleWhere((entry) => entry.id == kiosk.id).cookie,
      isNull,
    );
    await controller.findKiosks();
    await controller.forget(kiosk.id);
    expect((await device.load()).any((entry) => entry.id == kiosk.id), false);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
  testWidgets('native operator preferences and home widget bridge', (
    tester,
  ) async {
    final platform = OperatorPlatform();
    final original = await platform.loadPreferences();
    final settings = OperatorSettings(platform: platform);
    await settings.initialize();
    try {
      await settings.setTheme(OperatorTheme.light);
      await settings.setLocale('ko');
      await settings.setAdjustmentSeconds(300);
      await settings.setHaptics(false);
      final restored = OperatorSettings(platform: platform);
      await restored.initialize();
      expect(restored.theme, OperatorTheme.light);
      expect(restored.locale, 'ko');
      expect(restored.adjustmentSeconds, 300);
      expect(restored.haptics, false);
      expect(await platform.biometricAvailable(), isA<bool>());
      final timer = TimerSnapshot({
        'name': 'Synthetic widget service',
        'index': 0,
        'now': 0,
        'deadline': 120000,
        'items': [
          {'title': 'Synthetic countdown', 'seconds': 120},
          {'title': 'Synthetic next item', 'seconds': 60},
        ],
      });
      await restored.setWidgetEnabled(true);
      await restored.publishWidget(
        timer,
        connected: true,
        kioskName: 'Synthetic kiosk',
      );
      expect(restored.widgetError, false);
      await restored.setWidgetEnabled(false);
      await restored.publishWidget(
        timer,
        connected: true,
        kioskName: 'Synthetic kiosk',
      );
      expect(restored.widgetError, false);
    } finally {
      await platform.writeWidget(null);
      await platform.savePreferences(original);
    }
  });
}
