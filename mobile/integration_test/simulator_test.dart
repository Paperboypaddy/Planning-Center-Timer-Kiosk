import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart' as app;
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/platform.dart';

const address = String.fromEnvironment(
  'TIMER_SMOKE_ADDRESS',
  defaultValue: '127.0.0.1:18443',
);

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
    await controller.command('load', {'id': controller.services.single['id']});
    expect(controller.timer!.title, 'Welcome');
    await controller.command('start');
    expect(controller.timer!.running, true);
    await controller.command('adjust', {'seconds': 60});
    expect(controller.timer!.remaining(), greaterThan(100000));
    await controller.command('pause');
    expect(controller.timer!.running, false);
    await controller.command('jump', {'index': 1});
    expect(controller.timer!.title, 'Message');
    await controller.command('settings', {'seconds': 30, 'showNext': false});
    expect(controller.timer!.warning, 30);
    expect(controller.timer!.showNext, false);
    await controller.command('schedule', {'timeId': 't1'});
    expect(controller.timer!.scheduled, true);
    await controller.command('display');
    expect(controller.message, isNull);
    await controller.lifecycle(false);
    await controller.lifecycle(true);
    await tester.pump(const Duration(milliseconds: 100));
    await controller.idle();
    expect(controller.timer!.items, isEmpty);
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
}
