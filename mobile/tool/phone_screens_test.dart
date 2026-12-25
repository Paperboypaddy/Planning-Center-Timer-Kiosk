import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/main.dart';

import '../test/account_choice_test.dart' show sam;
import '../test/scan_sign_in_test.dart' show Phone, ScanApi;

/// Saves pictures of the sign-in screens in build/phone-screens. Nothing is
/// compared. Run it with `--update-goldens`.
void main() {
  setUpAll(() async {
    final fonts =
        '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
    Future<ByteData> read(String name) async =>
        ByteData.sublistView(await File('$fonts/$name').readAsBytes());
    final text = FontLoader('Roboto');
    for (final weight in ['Regular', 'Medium', 'Bold']) {
      text.addFont(read('Roboto-$weight.ttf'));
    }
    await text.load();
    await (FontLoader(
      'MaterialIcons',
    )..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  for (final (label, size, scale) in [
    ('phone', const Size(390, 844), 1.0),
    ('small', const Size(320, 568), 1.5),
  ]) {
    void screen(
      String name,
      ScanApi api,
      Future<void> Function(Phone phone) open, {
      bool paired = true,
      bool first = false,
    }) => testWidgets('$label $name', (tester) async {
      final phone = Phone(
        tester,
        api,
        paired: paired,
        account: first ? null : sam.toJson(),
      );
      await phone.open();
      tester.view.physicalSize = size * 2;
      tester.platformDispatcher.textScaleFactorTestValue = scale;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await phone.settle();
      await open(phone);
      await phone.settle();
      await expectLater(
        find.byType(ServiceTimerApp),
        matchesGoldenFile('../build/phone-screens/$label-$name.png'),
      );
      await phone.close();
    });

    screen('welcome', ScanApi(), (_) async {}, paired: false, first: true);
    screen(
      'kiosk-of-the-church',
      ScanApi(signedIn: false, planningCenter: true),
      (phone) => phone.controller.select(phone.api.kiosk, automatic: true),
    );
    screen(
      'kiosk-not-connected',
      ScanApi(signedIn: false),
      (phone) => phone.controller.select(phone.api.kiosk),
    );
    screen(
      'other-church',
      ScanApi(signedIn: false, planningCenter: true)
        ..finishError = 'other_church',
      (phone) => phone.controller.select(phone.api.kiosk),
    );
    screen('account-settings', ScanApi(), (phone) async {
      await phone.tester.tap(find.byTooltip('App preferences'));
      await phone.settle();
      await phone.tester.ensureVisible(find.text('Sam Example'));
    });
  }
}
