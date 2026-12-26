import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart' show SwitchListTile, TextField;
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';

import 'operator_test.dart' show FakeOperatorPlatform, TestDevice;
import 'production_test.dart' show NativeFixture, ProductionApi;

const _macro = {
  'id': 'intro',
  'itemId': '11',
  'when': 'start',
  'action': 'macro',
  'value': 'lights',
};

class _CueApi extends ProductionApi {
  bool supported = true, enabled = true, conflict = false;
  String revision = 'c1', service = 'plan';
  final writes = <(String, Json)>[];
  Json get status => {
    'revision': revision,
    'enabled': enabled,
    'configured': true,
    if (enabled) 'next': {'cue': _macro, 'at': 120000},
    'recent': [
      {'cue': _macro, 'at': 10000, 'status': 'failed'},
    ],
  };

  @override
  Future<ApiResult> request(
    Kiosk kiosk,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    if (path == 'cues' || path.startsWith('cues/')) {
      expect(kiosk.id, one.id);
      expect(cookie, 'synthetic');
      if (body != null) {
        writes.add((path, body));
        if (conflict) {
          revision = 'c2';
          throw const ApiException(409, 'Cues changed');
        }
        if (path == 'cues/enabled') enabled = body['enabled'] as bool;
      }
      return ApiResult({
        ...status,
        'serviceId': service,
        'items': [
          {'id': '11', 'title': 'Welcome'},
          {'id': '12', 'title': 'Song'},
        ],
        'cues': [
          _macro,
          {'id': 'old', 'itemId': '13', 'when': 'release', 'action': 'clear'},
        ],
        if (role == 'admin')
          'connection': {'address': '192.168.1.20', 'port': 1025},
      }, null);
    }
    final response = await super.request(
      kiosk,
      path,
      body: body,
      cookie: cookie,
      networkToken: networkToken,
    );
    if (path != 'timer' || !supported) return response;
    return ApiResult({
      ...response.json,
      'id': service,
      'capabilities': {'productionSuite': 1, 'cues': 1},
      'automation': status,
    }, null);
  }
}

void main() {
  late _CueApi api;
  late TimerController controller;
  setUp(() {
    api = _CueApi();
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

  test('older kiosks and viewers cannot change cue settings', () async {
    api.supported = false;
    await connect();
    expect(controller.supportsCues, isFalse);
    expect(await controller.readCues(), isNull);
    await controller.enableCues(false);
    api
      ..supported = true
      ..role = 'viewer';
    await controller.retryConnection();
    final settings = (await controller.readCues())!;
    expect(settings.connection, isNull);
    expect(settings.cues.length, 2);
    await controller.enableCues(false);
    await controller.saveCues(settings, []);
    await controller.saveCueConnection(settings, null);
    await controller.testCue(settings, 'intro');
    expect(api.writes, isEmpty);
  });

  test('operators can stop cues under hold but respect device locks', () async {
    api.held = true;
    await connect();
    final settings = (await controller.readCues())!;
    await controller.saveCues(settings, []);
    await controller.saveCueConnection(settings, null);
    await controller.testCue(settings, 'intro');
    await controller.enableCues(false);
    expect(controller.timer!.automation?['enabled'], isFalse);
    await controller.operatorSettings.setControlsLocked(true);
    await controller.enableCues(true);
    await controller.operatorSettings.setControlsLocked(false);
    await controller.operatorSettings.setObserverMode(true);
    await controller.enableCues(true);
    expect(api.writes.single.$1, 'cues/enabled');
    expect(api.writes.single.$2, {'enabled': false});
  });

  test('conflict refreshes state without repeating a write', () async {
    api
      ..enabled = false
      ..conflict = true;
    await connect();
    expect(await controller.enableCues(true), isNull);
    expect(controller.timer!.automation?['revision'], 'c2');
    expect(controller.message, 'Cues changed');
    expect(api.writes.single.$1, 'cues/enabled');
    expect(api.writes.single.$2, {'enabled': true, 'revision': 'c1'});
  });

  test(
    'administrator changes reference the reviewed service and revision',
    () async {
      api.role = 'admin';
      await connect();
      final settings = (await controller.readCues())!;
      await controller.saveCueConnection(settings, null);
      await controller.saveCues(settings, [
        ...settings.cues,
        {'itemId': '12', 'when': 'remaining', 'seconds': 15, 'action': 'clear'},
      ]);
      await controller.testCue(settings, 'intro');
      expect(api.writes.map((entry) => entry.$1), [
        'cues/connections',
        'cues',
        'cues/test',
      ]);
      expect(api.writes.first.$2, {'revision': 'c1', 'connection': null});
      final body = api.writes[1].$2;
      expect(body['serviceId'], 'plan');
      expect(body['revision'], 'c1');
      expect(body['cues'][1]['id'], 'old');
      expect(body['cues'][2]['id'], isNull);
      expect(api.writes.last.$2, {
        'revision': 'c1',
        'serviceId': 'plan',
        'id': 'intro',
      });
      api.held = true;
      await controller.retryConnection();
      await controller.testCue(settings, 'intro');
      api
        ..held = false
        ..service = 'replacement';
      await controller.retryConnection();
      await controller.testCue(settings, 'intro');
      await controller.saveCues(settings, []);
      expect(api.writes.length, 3);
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

  testWidgets('viewers see outcomes without setup or a working switch', (
    tester,
  ) async {
    api.role = 'viewer';
    await open(tester);
    expect(find.textContaining('Next cue'), findsOneWidget);
    expect(find.textContaining('Failed'), findsOneWidget);
    final toggle = tester.widget<SwitchListTile>(find.byType(SwitchListTile));
    expect(toggle.onChanged, isNull);
    await press(tester, find.text('ProPresenter cues'));
    expect(find.text('Add cue'), findsNothing);
    expect(find.text('Send now'), findsNothing);
    expect(find.text('Unmatched item · 13'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('editing a macro preserves its ID and unmatched cues', (
    tester,
  ) async {
    api.role = 'admin';
    await open(tester);
    await press(tester, find.text('ProPresenter cues'));
    await press(tester, find.text('Edit cue').first);
    await tester.enterText(find.byType(TextField), 'bad/id');
    await press(tester, find.text('Save'));
    expect(api.writes, isEmpty);
    await tester.enterText(find.byType(TextField), 'new-lights');
    await press(tester, find.text('Save'));
    final cues = api.writes.single.$2['cues'];
    expect(cues[0], {..._macro, 'value': 'new-lights'});
    expect(cues[1]['id'], 'old');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  for (final (action, label) in [
    ('timerStart', 'Start timer'),
    ('timerStop', 'Stop timer'),
  ]) {
    testWidgets('$label validates and sends a ProPresenter timer ID', (
      tester,
    ) async {
      api.role = 'admin';
      await open(tester);
      await press(tester, find.text('ProPresenter cues'));
      await press(tester, find.text('Edit cue').first);
      await press(tester, find.text('Run macro'));
      await press(tester, find.text(label).last);
      final field = find.byType(TextField);
      expect(tester.widget<TextField>(field).controller!.text, isEmpty);
      expect(find.text('Timer ID'), findsOneWidget);
      await tester.enterText(field, 'bad/id');
      await press(tester, find.text('Save'));
      expect(api.writes, isEmpty);
      await tester.enterText(field, 'Message_2-A');
      await press(tester, find.text('Save'));
      expect(api.writes.single.$1, 'cues');
      expect(api.writes.single.$2['cues'][0], {
        ..._macro,
        'action': action,
        'value': 'Message_2-A',
      });
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
    });
  }

  testWidgets('connection validation and stale settings require a refresh', (
    tester,
  ) async {
    api.role = 'admin';
    await open(tester);
    await press(tester, find.text('ProPresenter cues'));
    api.revision = 'c2';
    await controller.retryConnection();
    await tester.pumpAndSettle();
    expect(find.textContaining('Cues changed.'), findsOneWidget);
    await press(tester, find.text('Refresh'));
    await press(tester, find.text('ProPresenter connection').last);
    await tester.enterText(find.byType(TextField).first, '127.0.0.1');
    await press(tester, find.text('Save'));
    expect(api.writes, isEmpty);
    expect(find.textContaining('Enter a private IPv4'), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, '172.16.0.20');
    await press(tester, find.text('Save'));
    expect(api.writes.single.$1, 'cues/connections');
    expect(api.writes.single.$2, {
      'revision': 'c2',
      'connection': {'address': '172.16.0.20', 'port': 1025},
    });
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('Send now requires explicit confirmation while cues are off', (
    tester,
  ) async {
    api
      ..role = 'admin'
      ..enabled = false;
    await open(tester);
    await press(tester, find.text('ProPresenter cues'));
    await press(tester, find.text('Send now').first);
    expect(find.text('Send to ProPresenter now?'), findsOneWidget);
    await press(tester, find.text('Cancel'));
    expect(api.writes, isEmpty);
    await press(tester, find.text('Send now').first);
    await press(tester, find.text('Send now').last);
    expect(api.writes.single.$1, 'cues/test');
    expect(find.text('Test cue sent.'), findsOneWidget);
    expect(controller.timer!.automation?['enabled'], isFalse);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
}
