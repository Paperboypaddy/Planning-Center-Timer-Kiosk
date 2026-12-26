import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/demo.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/platform.dart';

class FakeOperatorPlatform extends OperatorPlatform {
  Json prefs = {};
  bool enrolled = true, allowAuthentication = true;
  final List<bool> biometricRequests = [];
  final List<Json?> snapshots = [];
  final List<OperatorFeedback> feedbacks = [];
  @override
  Future<Json> loadPreferences() async => Map.of(prefs);
  @override
  Future<void> savePreferences(Json values) async {
    prefs = Map.of(values);
  }

  @override
  Future<bool> biometricAvailable() async => enrolled;
  @override
  Future<bool> authenticate({
    required bool biometricOnly,
    required String reason,
  }) async {
    biometricRequests.add(biometricOnly);
    return allowAuthentication;
  }

  @override
  Future<void> writeWidget(Json? snapshot) async {
    snapshots.add(snapshot == null ? null : Map.of(snapshot));
  }

  @override
  Future<void> feedback(OperatorFeedback value) async {
    feedbacks.add(value);
  }
}

class TestApi implements KioskApi {
  final List<Json> writes = [];
  int remaining = 120000, revision = 0;
  int? failAtWrite;
  bool offline = false;
  final kiosk = Kiosk(
    name: 'Synthetic kiosk',
    address: Uri.parse('https://example.invalid'),
    der: Uint8List.fromList([1, 2, 3]),
  );
  @override
  Future<Kiosk> inspect(Uri address, String name) async => kiosk;
  @override
  Future<ApiResult> request(
    Kiosk target,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    if (offline) throw StateError('Synthetic offline');
    if (path == 'auth/status') {
      return const ApiResult({
        'authenticated': true,
        'setupRequired': false,
      }, null);
    }
    if (path == 'state') {
      return const ApiResult({
        'services': [
          {'id': '1', 'name': 'Sunday'},
        ],
      }, null);
    }
    if (path == 'timer') {
      if (body != null) {
        writes.add(body);
        if (writes.length == failAtWrite) {
          throw const ApiException(409, 'Synthetic revision conflict');
        }
        if (body['action'] == 'adjust') {
          remaining += (body['seconds'] as int) * 1000;
        }
        revision++;
      }
      return ApiResult({
        'revision': 'r$revision',
        'name': 'Sunday',
        'index': 0,
        'remaining': remaining,
        'deadline': null,
        'now': 0,
        'connected': true,
        'items': [
          {'title': 'Welcome', 'seconds': 120},
          {'title': 'Message', 'seconds': 600},
        ],
      }, null);
    }
    if (body != null) writes.add(body);
    return const ApiResult({}, null);
  }
}

class TestDevice implements DevicePlatform {
  /// Local only, as chosen earlier. Null is a first launch.
  Json? account = {};
  @override
  Future<Json?> loadAccount() async => account;
  @override
  Future<void> saveAccount(Json value) async => account = value;
  TestDevice(Kiosk kiosk)
    : records = [
        SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: kiosk.address,
          cookie: 'synthetic',
        ),
      ];
  List<SavedKiosk> records;
  @override
  Stream<Json> get discoveries => const Stream.empty();
  @override
  Future<void> startDiscovery() async {}
  @override
  Future<void> stopDiscovery() async {}
  @override
  Future<void> keepAwake(bool enabled) async {}
  @override
  Future<List<SavedKiosk>> load() async => records;
  @override
  Future<void> save(List<SavedKiosk> kiosks) async {
    records = kiosks;
  }

  @override
  Future<void> recover(List<SavedKiosk> kiosks) => save(kiosks);
}

void main() {
  test(
    'operator preferences persist and biometric unlock honors fallback',
    () async {
      final platform = FakeOperatorPlatform();
      final settings = OperatorSettings(platform: platform);
      await settings.initialize();
      await settings.setTheme(OperatorTheme.amoled);
      await settings.setLocale('ko');
      await settings.setAdjustmentSeconds(300);
      await settings.toggleFavorite('synthetic');
      await settings.setObserverMode(true);
      await settings.setControlsLocked(true);
      await settings.setReducedMotion(true);
      await settings.setColorblind(true);
      await settings.setOnboardingSeen(true);
      expect(await settings.setBiometricEnabled(true), true);
      final restored = OperatorSettings(platform: platform);
      await restored.initialize();
      expect(restored.theme, OperatorTheme.amoled);
      expect(restored.locale, 'ko');
      expect(restored.adjustmentSeconds, 300);
      expect(restored.favoriteIds, {'synthetic'});
      expect(
        restored.observerMode &&
            restored.controlsLocked &&
            restored.reducedMotion &&
            restored.colorblind &&
            restored.onboardingSeen,
        true,
      );
      expect(restored.locked, true);
      platform.allowAuthentication = false;
      expect(await restored.unlock(), false);
      expect(restored.locked, true);
      platform.allowAuthentication = true;
      expect(await restored.unlock(), true);
      expect(platform.biometricRequests, [true, false, false]);
      expect(restored.locked, false);
      restored.lock();
      expect(restored.locked, true);
    },
  );

  test('widget is opt-in, excludes credentials, clears on lock and haptics honor preference', () async {
    final platform = FakeOperatorPlatform();
    final settings = OperatorSettings(platform: platform);
    await settings.initialize();
    final timer = TimerSnapshot({
      'name': 'Service',
      'index': 0,
      'items': [
        {'title': 'Welcome', 'seconds': 60},
        {'title': 'Next', 'seconds': 120},
      ],
      'now': 1000,
      'deadline': 61000,
      'cookie': 'never-export',
    });
    await settings.publishWidget(
      timer,
      connected: true,
      kioskName: 'Auditorium',
    );
    expect(platform.snapshots.every((entry) => entry == null), true);
    await settings.setWidgetEnabled(true);
    await settings.publishWidget(
      timer,
      connected: true,
      kioskName: 'Auditorium',
    );
    expect(platform.snapshots.last?['title'], 'Welcome');
    expect(platform.snapshots.last?['next'], 'Next');
    expect(platform.snapshots.last.toString(), isNot(contains('never-export')));
    await settings.feedback(OperatorFeedback.warning);
    await settings.feedback(OperatorFeedback.overtime);
    await settings.setHaptics(false);
    await settings.feedback(OperatorFeedback.command);
    expect(platform.feedbacks, [
      OperatorFeedback.warning,
      OperatorFeedback.overtime,
    ]);
    await settings.setBiometricEnabled(true);
    settings.lock();
    await settings.publishWidget(
      timer,
      connected: true,
      kioskName: 'Auditorium',
    );
    expect(platform.snapshots.last, isNull);
  });

  test('demo independently exercises timer, plans, short increments and observer restriction', () async {
    final platform = FakeOperatorPlatform();
    final settings = OperatorSettings(platform: platform);
    final demo = createDemoController(settings: settings);
    addTearDown(demo.dispose);
    await demo.initialize();
    expect(demo.demoMode, true);
    expect(demo.page, Page.timer);
    expect(demo.timer!.title, 'Pre-service countdown');
    await demo.adjustTime(-15);
    expect(demo.timer!.remaining(), 285000);
    await demo.command('start');
    expect(demo.timer!.running, true);
    await demo.command('pause');
    expect(demo.timer!.running, false);
    expect(await demo.importablePlans(), isNotEmpty);
    await demo.importPlan('demo-evening');
    expect(demo.services.any((entry) => entry['id'] == 'demo-evening'), true);
    await demo.command('load', {'id': 'demo-evening'});
    expect(demo.timer!.name, contains('Evening'));
    await settings.setObserverMode(true);
    await demo.command('jump', {'index': 2});
    expect(demo.timer!.index, 0);
    await settings.setObserverMode(false);
    await demo.command('jump', {'index': 2});
    expect(demo.timer!.index, 2);
    await demo.command('schedule', {'timeId': 'morning'});
    expect(demo.timer!.scheduled, true);
    expect(platform.snapshots.every((value) => value == null), true);
  });

  test('live adjustments use sequential revisions, stop on conflict and recover transient connection', () async {
    final api = TestApi();
    final settings = OperatorSettings(platform: FakeOperatorPlatform());
    final controller = TimerController(
      api,
      TestDevice(api.kiosk),
      operatorSettings: settings,
    );
    addTearDown(controller.dispose);
    await controller.initialize();
    await controller.select(api.kiosk);
    expect(controller.page, Page.timer);
    expect(controller.connectionQuality, ConnectionQuality.excellent);
    expect(controller.nextPollDelay, const Duration(seconds: 2));
    await controller.adjustTime(15);
    expect(api.writes, isEmpty);
    api.failAtWrite = 3;
    await controller.adjustTime(300);
    expect(api.writes.map((entry) => entry['seconds']), [60, 60, 60]);
    expect(api.writes.map((entry) => entry['revision']), ['r0', 'r1', 'r2']);
    expect(controller.timer!.remaining(), 240000);
    expect(controller.message, contains('conflict'));
    await settings.setControlsLocked(true);
    await controller.command('start');
    await controller.importPlan('synthetic');
    await controller.idle();
    expect(api.writes.length, 3);
    await settings.setControlsLocked(false);
    api.offline = true;
    await controller.retryConnection();
    expect(controller.page, Page.timer);
    expect(controller.reconnecting, true);
    expect(controller.nextPollDelay, const Duration(seconds: 1));
    await controller.command('start');
    expect(api.writes.length, 3);
    api.offline = false;
    await controller.retryConnection();
    expect(controller.reconnecting, false);
    expect(controller.lastSynchronized, isNotNull);
    expect(controller.diagnostics.toString(), isNot(contains('synthetic')));
    await controller.lifecycle(false);
    expect(controller.reconnecting, true);
    await controller.command('start');
    expect(api.writes.length, 3);
    await controller.lifecycle(true);
    await controller.retryConnection();
    expect(controller.reconnecting, false);
  });
}
