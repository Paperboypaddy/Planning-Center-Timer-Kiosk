import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart'
    show SwitchListTile, Theme, MaterialApp;
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';

import 'widget_test.dart' show FakeApi, FakeDevice;

class _PreferencesPlatform extends OperatorPlatform {
  Json saved = {};
  bool approved = true;
  @override
  Future<Json> loadPreferences() async => saved;
  @override
  Future<void> savePreferences(Json values) async => saved = values;
  @override
  Future<bool> biometricAvailable() async => true;
  @override
  Future<bool> authenticate({
    required bool biometricOnly,
    required String reason,
  }) async => approved;
  @override
  Future<void> writeWidget(Json? snapshot) async {}
  @override
  Future<void> feedback(OperatorFeedback value) async {}
}

void main() {
  late _PreferencesPlatform platform;
  late OperatorSettings settings;
  late FakeDevice device;
  late TimerController controller;
  late FakeApi api;
  setUp(() {
    platform = _PreferencesPlatform();
    device = FakeDevice();
    api = FakeApi();
  });
  tearDown(() async {
    await device.events.close();
  });

  Future<void> open(
    WidgetTester tester, {
    Size size = const Size(390, 844),
  }) async {
    settings = OperatorSettings(platform: platform);
    controller = TimerController(api, device, operatorSettings: settings);
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
      tester.platformDispatcher.clearTextScaleFactorTestValue();
    });
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await tester.pumpAndSettle();
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  }

  testWidgets('first-run guide, offline demo, focus, guard, and exit', (
    tester,
  ) async {
    await open(tester);
    await press(tester, find.text('Connection guide'));
    expect(find.text('Compare five symbols'), findsOneWidget);
    await press(tester, find.text('Try the demo').last);
    expect(settings.onboardingSeen, isTrue);
    expect(find.text('Demo service'), findsOneWidget);
    expect(find.text('Est. finish', findRichText: true), findsNothing);
    expect(find.textContaining('If started now'), findsOneWidget);
    await press(tester, find.byTooltip('Focus mode'));
    expect(find.text('Service order'), findsNothing);
    expect(find.text('Start'), findsOneWidget);
    await press(tester, find.byTooltip('Lock controls'));
    expect(find.text('Start'), findsNothing);
    await press(tester, find.text('Controls locked'));
    await press(tester, find.text('Unlock'));
    await press(tester, find.byTooltip('Exit focus mode'));
    await press(tester, find.byTooltip('Settings'));
    await press(tester, find.text('App preferences'));
    await press(tester, find.text('15 sec'));
    await press(tester, find.byTooltip('Close'));
    await press(tester, find.text('+15 sec'));
    expect(find.text('05:15'), findsOneWidget);
    await press(tester, find.byTooltip('Settings'));
    await press(tester, find.text('App preferences'));
    await press(tester, find.text('Observer mode'));
    await press(tester, find.byTooltip('Close'));
    expect(find.text('Observer mode'), findsOneWidget);
    expect(find.text('Start'), findsNothing);
    expect(find.byTooltip('Services'), findsNothing);
    await press(tester, find.byTooltip('Exit demo'));
    expect(find.text('Choose a kiosk'), findsOneWidget);
    expect(api.calls, isEmpty);
    expect(device.writes, 0);
    await close(tester);
  });

  testWidgets('landscape transport, responsive focus and connection details', (
    tester,
  ) async {
    await open(tester, size: const Size(844, 390));
    await press(tester, find.text('Try the demo').last);
    expect(
      tester.getCenter(find.text('Start')).dx,
      greaterThan(tester.getCenter(find.text('05:00')).dx),
    );
    await press(tester, find.byTooltip('Focus mode'));
    expect(find.text('Service order'), findsNothing);
    await press(tester, find.byTooltip('Exit focus mode'));
    await press(tester, find.text('Service order'));
    expect(find.text('Timeline'), findsOneWidget);
    await press(tester, find.byTooltip('Close'));
    await press(tester, find.byTooltip('Settings'));
    await press(tester, find.text('Connection details'));
    expect(find.text('Practice mode'), findsWidgets);
    expect(tester.takeException(), isNull);
    await close(tester);
  });

  testWidgets('theme, locale, accessible settings and biometric gate', (
    tester,
  ) async {
    await open(tester);
    await press(tester, find.byTooltip('App preferences'));
    await press(tester, find.text('Light'));
    expect(
      Theme.of(tester.element(find.text('Light'))).brightness,
      Brightness.light,
    );
    await press(tester, find.text('AMOLED'));
    expect(
      Theme.of(tester.element(find.text('AMOLED'))).scaffoldBackgroundColor,
      const Color(0xff000000),
    );
    await press(tester, find.text('Reduce motion'));
    await press(tester, find.text('Colorblind-friendly colors'));
    await press(tester, find.text('Haptic feedback'));
    await press(tester, find.text('Home screen widget'));
    await press(tester, find.text('Biometric app lock'));
    expect(settings.biometricEnabled, isTrue);
    expect(settings.reducedMotion, isTrue);
    expect(settings.colorblind, isTrue);
    expect(settings.haptics, isFalse);
    expect(settings.widgetEnabled, isTrue);
    await press(tester, find.text('한국어'));
    expect(find.text('앱 설정'), findsOneWidget);
    expect(find.byType(SwitchListTile), findsWidgets);
    await press(tester, find.byTooltip('닫기'));
    expect(find.text('키오스크 선택'), findsOneWidget);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    expect(settings.locked, isTrue);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Service Timer 잠김'), findsOneWidget);
    await press(tester, find.text('잠금 해제'));
    expect(find.text('키오스크 선택'), findsOneWidget);
    expect(
      tester.widget<MaterialApp>(find.byType(MaterialApp)).locale,
      const Locale('ko'),
    );
    await close(tester);
  });

  testWidgets('service search and favorites work on the live controller', (
    tester,
  ) async {
    final k = await api.inspect(kioskAddress('live.local'), 'Zeta');
    device.stored = [
      SavedKiosk(
        id: 'other',
        name: 'Alpha',
        address: kioskAddress('alpha.local'),
      ),
      SavedKiosk(
        id: k.id,
        name: k.name,
        address: k.address,
        cookie: 'synthetic',
      ),
    ];
    await open(tester);
    await press(tester, find.byTooltip('Kiosk options').last);
    await press(tester, find.text('Add to favorites'));
    expect(settings.favoriteIds, contains(k.id));
    expect(
      tester.getCenter(find.text('Zeta')).dy,
      lessThan(tester.getCenter(find.text('Alpha')).dy),
    );
    await controller.select(k);
    await tester.pumpAndSettle();
    await press(tester, find.byTooltip('Services'));
    await tester.enterText(find.byType(EditableText), 'unmatched');
    await tester.pumpAndSettle();
    expect(find.text('No matching services.'), findsOneWidget);
    await tester.enterText(find.byType(EditableText), 'sun');
    await tester.pumpAndSettle();
    expect(find.text('Sunday'), findsWidgets);
    await close(tester);
  });

  testWidgets('practice pairing and account setup are fully offline', (
    tester,
  ) async {
    await open(tester);
    await press(tester, find.text('Try the demo'));
    await press(tester, find.byTooltip('Settings'));
    await press(tester, find.text('Practice pairing'));
    await tester.tap(find.text('Demo auditorium'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    expect(find.text('Practice TV'), findsOneWidget);
    await tester.tap(find.text('They match'));
    await tester.pumpAndSettle();
    expect(find.byType(EditableText), findsNothing);
    await press(tester, find.text('Create demo account'));
    expect(find.text('Start'), findsOneWidget);
    expect(api.calls, isEmpty);
    expect(device.writes, 0);
    await close(tester);
  });

  testWidgets('plan type and date narrow search before import', (tester) async {
    await open(tester);
    await press(tester, find.text('Try the demo'));
    await press(tester, find.byTooltip('Services'));
    await press(tester, find.text('Import sample plan'));
    await press(tester, find.byTooltip('Service type'));
    await press(tester, find.text('Youth & Community').last);
    expect(find.textContaining('Evening service'), findsNothing);
    expect(find.textContaining('Youth gathering'), findsOneWidget);
    expect(find.textContaining('Prayer night'), findsOneWidget);
    final date = tester
        .widget<Text>(find.textContaining('Youth gathering'))
        .data!
        .split(' · ')
        .first;
    await press(tester, find.byTooltip('Service date'));
    await press(tester, find.text(date).last);
    expect(find.textContaining('Prayer night'), findsNothing);
    await press(tester, find.textContaining('Youth gathering'));
    expect(find.text('Youth gathering'), findsOneWidget);
    await close(tester);
  });

  testWidgets('Spanish preference switches the console, dialogs and demo', (
    tester,
  ) async {
    await open(tester);
    await press(tester, find.byTooltip('App preferences'));
    await press(tester, find.text('Español'));
    expect(platform.saved['locale'], 'es');
    expect(find.text('Preferencias de la aplicación'), findsOneWidget);
    await press(tester, find.byTooltip('Cerrar'));
    expect(find.text('Elige un quiosco'), findsOneWidget);
    await press(tester, find.text('Probar la demostración').last);
    expect(find.text('Servicio de demostración'), findsOneWidget);
    expect(find.text('Elemento 1 de 6'), findsOneWidget);
    await press(tester, find.byTooltip('Modo de concentración'));
    expect(find.text('Iniciar'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await close(tester);
  });

  testWidgets('large-text Korean console, focus and settings stay usable', (
    tester,
  ) async {
    platform.saved = {'locale': 'ko', 'theme': 'light', 'colorblind': true};
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    await open(tester, size: const Size(320, 640));
    await press(tester, find.text('데모 체험'));
    await press(tester, find.byTooltip('집중 모드'));
    expect(find.text('시작'), findsOneWidget);
    await press(tester, find.byTooltip('집중 모드 종료'));
    await press(tester, find.byTooltip('설정'));
    await press(tester, find.text('앱 설정'));
    await press(tester, find.text('동작 줄이기'));
    expect(settings.reducedMotion, isTrue);
    expect(tester.takeException(), isNull);
    await close(tester);
  });
}
