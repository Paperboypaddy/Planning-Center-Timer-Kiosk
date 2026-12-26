import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter/rendering.dart';
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/platform.dart';

class FakeDevice implements DevicePlatform {
  /// Local only, as chosen earlier. Null is a first launch.
  Json? account = {};
  @override
  Future<Json?> loadAccount() async => account;
  @override
  Future<void> saveAccount(Json value) async => account = value;
  final events = StreamController<Json>.broadcast();
  List<SavedKiosk> stored = [];
  Object? readError;
  bool failWrite = false;
  int writes = 0;
  int recoveries = 0;
  @override
  Stream<Json> get discoveries => events.stream;
  @override
  Future<void> startDiscovery() async {}
  @override
  Future<void> stopDiscovery() async {}
  @override
  Future<void> keepAwake(bool enabled) async {}
  @override
  Future<List<SavedKiosk>> load() async {
    if (readError != null) throw readError!;
    return stored;
  }

  @override
  Future<void> recover(List<SavedKiosk> kiosks) async {
    recoveries++;
    if (failWrite) throw StateError('Synthetic recovery failure');
    stored = kiosks;
    readError = null;
  }

  @override
  Future<void> save(List<SavedKiosk> kiosks) async {
    writes++;
    if (failWrite) throw StateError('Synthetic storage failure');
    stored = kiosks;
  }
}

class FakeApi implements KioskApi {
  final calls = <String>[];
  final bodies = <Json>[];
  final cookies = <String?>[];
  final errors = <String, ApiException>{};
  final unreachable = <Uri>{};
  @override
  Future<Kiosk> inspect(Uri address, String name) async =>
      Kiosk(name: name, address: address, der: Uint8List.fromList([1, 2, 3]));
  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    calls.add(path);
    cookies.add(cookie);
    if (body != null) bodies.add(body);
    if (path == 'auth/status' && unreachable.contains(kiosk.address)) {
      throw StateError('Synthetic unreachable address');
    }
    if (errors[path] case final error?) throw error;
    return switch (path) {
      'pairing/start' => const ApiResult({
        'id': 'pair',
        'nonce': 'AQID',
        'ttl': 30000,
      }, null),
      'pairing/reveal' ||
      'pairing/finish' => const ApiResult({'ok': true}, null),
      'auth/status' => ApiResult({
        'authenticated': cookie != null,
        'setupRequired': false,
      }, null),
      'auth/login' => const ApiResult({'ok': true}, 'kiosk_session=synthetic'),
      'state' => const ApiResult({
        'services': [
          {'id': '1', 'name': 'Sunday'},
        ],
      }, null),
      'timer' => ApiResult({
        'revision': 'r1',
        'index': 0,
        'name': 'Sunday',
        'remaining': 60000,
        'warning': 30,
        'items': [
          {'title': 'Welcome', 'seconds': 60},
        ],
        'connected': true,
        'deadline': null,
        'now': 0,
        'times': [],
      }, null),
      _ => const ApiResult({}, null),
    };
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('servicetimer/operator'),
          (call) async => null,
        );
  });

  testWidgets('manual kiosk, pairing, login and timer command', (tester) async {
    final api = FakeApi();
    final device = FakeDevice();
    final controller = TimerController(api, device);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    expect(find.text('Choose a kiosk'), findsOneWidget);
    await tester.tap(find.text('Enter an address'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(EditableText), 'kiosk.local');
    await tester.tap(find.text('Connect'));
    await tester.pumpAndSettle();
    expect(find.text('kiosk.local'), findsOneWidget);
    await tester.tap(find.text('kiosk.local'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Match the TV'), findsOneWidget);
    await tester.tap(find.text('They match'));
    await tester.pumpAndSettle();
    expect(find.text('Sign in'), findsWidgets);
    await tester.enterText(find.byType(EditableText).at(0), 'admin');
    await tester.enterText(
      find.byType(EditableText).at(1),
      'synthetic password',
    );
    await tester.tap(find.text('Sign in').last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Welcome'), findsWidgets);
    expect(device.stored.single.cookie, 'kiosk_session=synthetic');
    await tester.tap(find.text('Start'));
    await tester.pump();
    expect(api.bodies.last['action'], 'start');
    expect(api.bodies.last['revision'], 'r1');
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 7));
    await device.events.close();
  });

  testWidgets(
    'DNS-SD discovery, TV identification and resume restart polling',
    (tester) async {
      final api = FakeApi();
      final device = FakeDevice();
      final kiosk = await api.inspect(
        kioskAddress('kiosk.local'),
        'Sunday kiosk',
      );
      device.stored = [
        SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: kiosk.address,
          cookie: 'kiosk_session=synthetic',
        ),
      ];
      final controller = TimerController(api, device);
      await tester.pumpWidget(ServiceTimerApp(controller: controller));
      await tester.pump();
      device.events.add({
        'address': 'https://kiosk.local',
        'name': 'Sunday kiosk',
      });
      await tester.pump();
      expect(controller.online.containsKey(kiosk.id), true);
      await controller.select(controller.online[kiosk.id]!);
      await tester.pump();
      expect(controller.timer?.title, 'Welcome');
      final before = api.calls.where((path) => path == 'timer').length;
      final prompt = await controller.beginPair(kiosk);
      await tester.pump(const Duration(seconds: 1));
      expect(api.calls.where((path) => path == 'timer').length, before);
      await controller.finishPair(prompt!, true, identifyOnly: true);
      await tester.pump(controller.nextPollDelay);
      await tester.pump();
      expect(
        api.calls.where((path) => path == 'timer').length,
        greaterThan(before),
      );
      await controller.lifecycle(false);
      final paused = api.calls.where((path) => path == 'timer').length;
      await tester.pump(const Duration(seconds: 1));
      expect(api.calls.where((path) => path == 'timer').length, paused);
      await controller.lifecycle(true);
      await tester.pump(const Duration(milliseconds: 10));
      expect(
        api.calls.where((path) => path == 'timer').length,
        greaterThan(paused),
      );
      await tester.pumpWidget(const SizedBox());
      await device.events.close();
    },
  );

  testWidgets('timer fits a narrow screen with large accessibility text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
      tester.platformDispatcher.clearTextScaleFactorTestValue();
    });
    final api = FakeApi();
    final device = FakeDevice();
    final kiosk = await api.inspect(
      kioskAddress('kiosk.local'),
      'Sunday kiosk',
    );
    device.stored = [
      SavedKiosk(
        id: kiosk.id,
        name: kiosk.name,
        address: kiosk.address,
        cookie: 'kiosk_session=synthetic',
      ),
    ];
    final controller = TimerController(api, device);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    await controller.select(kiosk);
    await tester.pump();
    expect(find.text('Welcome'), findsWidgets);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
    await device.events.close();
  });

  testWidgets('unreadable secure storage is preserved and never overwritten', (
    tester,
  ) async {
    final device = FakeDevice();
    final api = FakeApi();
    final original = SavedKiosk(
      id: 'existing',
      name: 'Existing kiosk',
      address: kioskAddress('old.local'),
    );
    device.stored = [original];
    device.readError = StateError('Synthetic read failure');
    final controller = TimerController(api, device);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    expect(controller.storageWarning, isNotNull);
    final kiosk = await api.inspect(kioskAddress('test.local'), 'Test kiosk');
    final prompt = await controller.beginPair(kiosk);
    await controller.finishPair(prompt!, true);
    await controller.login('admin', 'synthetic');
    expect(controller.page, Page.timer);
    expect(controller.storageWarning, isNotNull);
    expect(device.writes, 0);
    expect(device.stored.single.id, original.id);
    expect(controller.needsStorageRecovery, true);
    await controller.recoverStorage();
    expect(device.recoveries, 1);
    expect(controller.storageWarning, isNull);
    expect(device.stored.single.cookie, 'kiosk_session=synthetic');
    await tester.pumpWidget(const SizedBox());
    await device.events.close();
  });

  testWidgets(
    'failed secure write keeps the usable in-memory session and reports storage',
    (tester) async {
      final device = FakeDevice()..failWrite = true;
      final api = FakeApi();
      final controller = TimerController(api, device);
      await tester.pumpWidget(ServiceTimerApp(controller: controller));
      await tester.pump();
      final kiosk = await api.inspect(kioskAddress('test.local'), 'Test kiosk');
      final prompt = await controller.beginPair(kiosk);
      await controller.finishPair(prompt!, true);
      await controller.login('admin', 'synthetic');
      expect(controller.page, Page.timer);
      expect(controller.saved[kiosk.id]?.cookie, 'kiosk_session=synthetic');
      expect(controller.message, isNull);
      expect(controller.storageWarning, contains('Secure storage'));
      expect(device.stored, isEmpty);
      await tester.pumpWidget(const SizedBox());
      await device.events.close();
    },
  );

  testWidgets(
    'a PCO authentication error preserves the kiosk session, while a kiosk 401 clears it',
    (tester) async {
      final device = FakeDevice();
      final api = FakeApi();
      final kiosk = await api.inspect(kioskAddress('test.local'), 'Test kiosk');
      device.stored = [
        SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: kiosk.address,
          cookie: 'kiosk_session=synthetic',
        ),
      ];
      final controller = TimerController(api, device);
      await tester.pumpWidget(ServiceTimerApp(controller: controller));
      await tester.pump();
      await controller.select(kiosk);
      api.errors['pco/plans'] = const ApiException(
        401,
        'Planning Center key rejected',
        code: 'unauthorized',
      );
      await controller.importablePlans();
      expect(controller.page, Page.timer);
      expect(device.stored.single.cookie, 'kiosk_session=synthetic');
      api.errors['timer'] = const ApiException(401, 'authentication required');
      await tester.pump(controller.nextPollDelay);
      await tester.pump();
      expect(controller.page, Page.login);
      expect(device.stored.single.cookie, isNull);
      await tester.pumpWidget(const SizedBox());
      await device.events.close();
    },
  );

  testWidgets(
    'known kiosk tries verified alternate addresses and saves only a working route',
    (tester) async {
      final device = FakeDevice();
      final api = FakeApi();
      final original = await api.inspect(
        kioskAddress('old.local'),
        'Known kiosk',
      );
      final next = kioskAddress('new.local');
      device.stored = [
        SavedKiosk(
          id: original.id,
          name: original.name,
          address: original.address,
          cookie: 'kiosk_session=synthetic',
        ),
      ];
      final controller = TimerController(api, device);
      await tester.pumpWidget(ServiceTimerApp(controller: controller));
      await tester.pump();
      device.events.add({
        'address': 'https://new.local',
        'name': 'Known kiosk',
      });
      await tester.pump();
      api.unreachable.add(original.address);
      await controller.select(original);
      expect(controller.page, Page.timer);
      expect(device.stored.single.address, next);
      await controller.findKiosks();
      await tester.pump();
      api.unreachable.add(next);
      await controller.select(await api.inspect(next, 'Known kiosk'));
      expect(controller.page, Page.kiosks);
      expect(controller.message, isNotNull);
      expect(device.stored.single.address, next);
      await tester.pumpWidget(const SizedBox());
      await device.events.close();
    },
  );

  testWidgets('timer navigation labels remain on one line at phone width', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });
    final api = FakeApi();
    final device = FakeDevice();
    final kiosk = await api.inspect(
      kioskAddress('kiosk.local'),
      'Sunday kiosk',
    );
    device.stored = [
      SavedKiosk(
        id: kiosk.id,
        name: kiosk.name,
        address: kiosk.address,
        cookie: 'kiosk_session=synthetic',
      ),
    ];
    final controller = TimerController(api, device);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    await controller.select(kiosk);
    await tester.pump();
    final back = tester.renderObject<RenderParagraph>(find.text('Back'));
    expect(
      back.getBoxesForSelection(
        const TextSelection(baseOffset: 0, extentOffset: 4),
      ),
      hasLength(1),
    );
    final next = tester.renderObject<RenderParagraph>(find.text('Next'));
    expect(
      next.getBoxesForSelection(
        const TextSelection(baseOffset: 0, extentOffset: 4),
      ),
      hasLength(1),
    );
    await tester.pumpWidget(const SizedBox());
    await device.events.close();
  });

  testWidgets(
    'service picker, display validation and session expiry close active sheets',
    (tester) async {
      final device = FakeDevice();
      final api = FakeApi();
      final kiosk = await api.inspect(kioskAddress('test.local'), 'Test kiosk');
      device.stored = [
        SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: kiosk.address,
          cookie: 'kiosk_session=synthetic',
        ),
      ];
      final controller = TimerController(api, device);
      await tester.pumpWidget(ServiceTimerApp(controller: controller));
      await tester.pump();
      await controller.select(kiosk);
      await tester.pumpAndSettle();
      // Tablet layout keeps the service order beside the timer.
      expect(
        tester.getCenter(find.text('Service order')).dx,
        greaterThan(tester.getCenter(find.text('Start')).dx),
      );
      Future<void> press(Finder item) async {
        await tester.ensureVisible(item);
        await tester.tap(item);
        await tester.pumpAndSettle();
      }

      await press(find.byTooltip('Services'));
      expect(find.text('Import from Planning Center'), findsOneWidget);
      await press(find.text('Sunday').last);
      await press(find.text('Load'));
      expect(api.bodies.last['action'], 'load');
      expect(api.bodies.last['id'], '1');
      await press(find.byTooltip('Settings'));
      await press(find.text('Display settings'));
      await tester.enterText(find.byType(EditableText), '4000');
      await press(find.text('Save'));
      expect(find.text('Enter 0–3600 seconds.'), findsOneWidget);
      await tester.enterText(find.byType(EditableText), '45');
      await press(find.text('Show next item'));
      await press(find.text('Save'));
      expect(api.bodies.last['seconds'], 45);
      expect(api.bodies.last['showNext'], false);
      await press(find.byTooltip('Settings'));
      api.errors['timer'] = const ApiException(401, 'authentication required');
      await tester.pump(controller.nextPollDelay);
      await tester.pumpAndSettle();
      expect(find.text('Display settings'), findsNothing);
      expect(find.text('Sign in'), findsWidgets);
      await tester.pumpWidget(const SizedBox());
      await device.events.close();
    },
  );

  testWidgets('manual connection and pairing remain usable with large text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 620);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
      tester.platformDispatcher.clearTextScaleFactorTestValue();
    });
    final device = FakeDevice();
    final controller = TimerController(FakeApi(), device);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pump();
    Future<void> press(String title) async {
      final item = find.text(title);
      await tester.ensureVisible(item);
      await tester.tap(item);
      await tester.pumpAndSettle();
    }

    await press('Enter an address');
    await tester.enterText(find.byType(EditableText), 'http://kiosk.local');
    await press('Connect');
    expect(find.textContaining('optional port'), findsOneWidget);
    await tester.enterText(find.byType(EditableText), 'kiosk.local');
    await press('Connect');
    // The pairing prompt has a live countdown and never settles.
    final kiosk = find.text('kiosk.local');
    await tester.ensureVisible(kiosk);
    await tester.tap(kiosk);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    await press('They match');
    expect(find.text('Sign in'), findsWidgets);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
    await device.events.close();
  });
}
