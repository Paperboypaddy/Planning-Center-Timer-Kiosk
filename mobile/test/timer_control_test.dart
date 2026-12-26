import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';

import 'operator_test.dart' show FakeOperatorPlatform, TestDevice;
import 'production_test.dart' show NativeFixture, ProductionApi;

class _ControlApi extends ProductionApi {
  bool enabled = true, mine = false, loaded = true, conflict = false;
  String? holder;
  int controlRevision = 0;
  final changes = <Json>[];

  Json get control => {
    'revision': 'control-$controlRevision',
    'enabled': enabled,
    'mine': mine,
    'holder': holder,
  };

  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    if (body != null) changes.add({'path': path, ...body});
    if (path == 'timer/control') {
      final action = body!['action'];
      expect(cookie, 'synthetic');
      expect(body['revision'], 'control-$controlRevision');
      controlRevision++;
      if (conflict) {
        holder = 'Another device';
        throw const ApiException(409, 'Timer control changed.');
      }
      switch (action) {
        case 'enable':
        case 'disable':
          enabled = action == 'enable';
          holder = null;
          mine = false;
        case 'take':
          mine = true;
          holder = 'Operator';
        case 'release':
          mine = false;
          holder = null;
      }
      return ApiResult(control, null);
    }
    if (path.startsWith('cues/')) {
      return const ApiResult({'revision': 'cue-1'}, null);
    }
    final response = await super.request(
      kiosk,
      path,
      body: body,
      cookie: cookie,
      networkToken: networkToken,
    );
    if (path != 'timer') return response;
    return ApiResult({
      ...response.json,
      'control': control,
      if (!loaded) 'items': [],
      'capabilities': {'productionSuite': 1, 'cues': 1},
      'automation': {'enabled': true, 'configured': true, 'revision': 'cue-1'},
    }, null);
  }
}

void main() {
  late _ControlApi api;
  late TimerController controller;
  setUp(() {
    api = _ControlApi();
  });

  // Create the controller and its pending storage writes on the test clock.
  void createController() {
    controller = TimerController(
      api,
      TestDevice(api.one),
      operatorSettings: OperatorSettings(
        platform: FakeOperatorPlatform(),
        productionPlatform: NativeFixture(),
      ),
    );
  }

  Future<void> connect() async {
    createController();
    addTearDown(controller.dispose);
    await controller.initialize();
    await controller.select(api.one);
  }

  test(
    'matching names do not authorize a second device or its watch',
    () async {
      api.holder = 'Operator';
      await connect();
      await controller.operatorSettings.setCompanionEnabled(true);
      final snapshot = controller.timer!;
      expect(snapshot.needsControl, isTrue);
      await controller.changeControl(snapshot.control!, 'take');
      await controller.changeControl(snapshot.control!, 'release');
      await controller.changeControl(snapshot.control!, 'disable');
      await controller.command('load', {'id': 'plan'});
      await controller.command('start');
      await controller.adjustTime(60);
      await controller.idle();
      await controller.enableCues(true);
      final result = await controller.companionCommand({
        'identity': api.one.id,
        'revision': snapshot.revision,
        'index': snapshot.index,
        'action': 'start',
      });
      expect(result['ok'], isFalse);
      expect(api.changes, isEmpty);
      await controller.enableCues(false);
      await controller.command('hold');
      await controller.command('releaseHold');
      expect(api.changes.length, 2);
      expect(api.changes.first, {'path': 'cues/enabled', 'enabled': false});
      expect(api.changes.last['action'], 'hold');
    },
  );

  test('taking and releasing control use the control revision', () async {
    await connect();
    final before = controller.timer!.control!;
    await controller.changeControl(before, 'take');
    expect(api.changes.single, {
      'path': 'timer/control',
      'revision': 'control-0',
      'action': 'take',
    });
    expect(controller.canSendProductionCommand, isTrue);
    await controller.command('start');
    await controller.changeControl(before, 'release');
    expect(api.changes.length, 2);
    await controller.changeControl(controller.timer!.control!, 'release');
    expect(api.changes.last['revision'], 'control-1');
    expect(controller.canSendProductionCommand, isFalse);
  });

  test(
    'observer mode, local locks and viewer roles prevent taking control',
    () async {
      await connect();
      final control = controller.timer!.control!;
      await controller.operatorSettings.setControlsLocked(true);
      await controller.changeControl(control, 'take');
      await controller.command('hold');
      await controller.enableCues(false);
      await controller.operatorSettings.setControlsLocked(false);
      await controller.operatorSettings.setObserverMode(true);
      await controller.changeControl(control, 'take');
      await controller.operatorSettings.setObserverMode(false);
      api.role = 'viewer';
      await controller.retryConnection();
      await controller.changeControl(control, 'take');
      await controller.command('hold');
      expect(api.changes, isEmpty);
    },
  );

  Future<void> open(WidgetTester tester) async {
    createController();
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pumpAndSettle();
    await controller.select(api.one);
    await tester.pumpAndSettle();
    expect(controller.page, Page.timer);
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  testWidgets('administrator enables single control before loading a service', (
    tester,
  ) async {
    api
      ..role = 'admin'
      ..enabled = false
      ..loaded = false;
    await open(tester);
    expect(find.text('Choose service'), findsOneWidget);
    await press(tester, find.byTooltip('Settings'));
    await press(tester, find.text('One controller at a time'));
    expect(find.text('Choose service'), findsNothing);
    await press(tester, find.text('Take control'));
    expect(find.text('You have control'), findsOneWidget);
    expect(find.text('Choose service'), findsOneWidget);
    await press(tester, find.text('Release control'));
    expect(find.text('Control available'), findsOneWidget);
    expect(api.changes.map((entry) => entry['action']), [
      'enable',
      'take',
      'release',
    ]);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('a conflict refreshes ownership without replaying the action', (
    tester,
  ) async {
    api.conflict = true;
    await open(tester);
    await press(tester, find.text('Take control'));
    expect(find.text('In control · Another device'), findsOneWidget);
    expect(api.changes.length, 1);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    expect(api.changes.length, 1);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(api.changes.last['action'], 'hold');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('admin release in focus mode requires confirmation', (
    tester,
  ) async {
    api
      ..role = 'admin'
      ..holder = 'Director';
    await open(tester);
    await press(tester, find.byTooltip('Focus mode'));
    await press(tester, find.text('Release control'));
    await press(tester, find.text('Cancel'));
    expect(api.changes, isEmpty);
    await press(tester, find.text('Release control'));
    await press(tester, find.text('Release control').last);
    expect(api.changes.single['action'], 'release');
    expect(find.text('Take control'), findsOneWidget);
    expect(find.text('Start'), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
}
