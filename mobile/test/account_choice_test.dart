import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';

import 'scan_sign_in_test.dart' show Phone, ScanApi;

const sam = PcoPerson(
  id: '501',
  name: 'Sam Example',
  organizationId: '77',
  organizationName: 'Example Church',
);

class FakeAccount extends PcoAccount {
  bool cancel = false;
  int calls = 0;
  @override
  Future<PcoPerson> signIn(PcoSignIn browser) async {
    calls++;
    if (cancel) {
      throw const ApiException(
        400,
        'Planning Center sign-in was canceled. Sign in when you are ready.',
      );
    }
    return sam;
  }
}

void main() {
  late FakeAccount planningCenter;

  void scenario(
    String name,
    Future<void> Function(Phone phone) run, {
    required ScanApi Function() api,
    bool paired = true,
    Json? account = const {},
    PcoSignIn Function()? browser,
  }) => testWidgets(name, (tester) async {
    planningCenter = FakeAccount();
    final phone = Phone(
      tester,
      api(),
      paired: paired,
      account: account,
      browser: browser?.call(),
      pcoAccount: planningCenter,
    );
    await phone.open();
    await run(phone);
    await phone.close();
  });

  ScanApi church() => ScanApi(
    role: 'operator',
    connected: true,
    signedIn: false,
    planningCenter: true,
  );
  const kioskForm =
      'An administrator must connect this kiosk to Planning Center first. Use a kiosk account for now.';

  group('first launch', () {
    scenario(
      'continuing local only is remembered',
      api: ScanApi.new,
      paired: false,
      account: null,
      (phone) async {
        expect(phone.controller.page, Page.welcome);
        expect(phone.controller.scanning, isFalse);
        await phone.tap('Continue local only');
        expect(phone.controller.page, Page.kiosks);
        expect(find.text('Choose a kiosk'), findsOneWidget);
        expect(phone.device.account, isEmpty);
        expect(planningCenter.calls, 0);
      },
    );

    scenario(
      'signing in keeps only the person and their church',
      api: ScanApi.new,
      paired: false,
      account: null,
      (phone) async {
        await phone.tap('Sign in with Planning Center');
        expect(phone.controller.page, Page.kiosks);
        expect(phone.device.account, sam.toJson());
      },
    );

    scenario(
      'canceling the sign-in keeps both choices open',
      api: ScanApi.new,
      paired: false,
      account: null,
      (phone) async {
        planningCenter.cancel = true;
        await phone.tap('Sign in with Planning Center');
        expect(phone.controller.page, Page.welcome);
        expect(find.textContaining('sign-in was canceled'), findsOneWidget);
        expect(phone.device.account, isNull);
        await phone.tap('Continue local only');
        expect(phone.controller.page, Page.kiosks);
      },
    );

    scenario(
      'a saved choice is not asked again',
      api: ScanApi.new,
      paired: false,
      account: sam.toJson(),
      (phone) async {
        expect(phone.controller.page, Page.kiosks);
        expect(phone.controller.person?.name, 'Sam Example');
      },
    );

    scenario(
      'an existing install keeps its kiosks and stays local',
      api: church,
      account: null,
      (phone) async {
        expect(phone.controller.page, Page.kiosks);
        expect(phone.controller.saved, hasLength(1));
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.controller.page, Page.login);
        expect(find.text('Continue with Planning Center'), findsNothing);
        expect(phone.signIn.urls, isEmpty);
        expect(phone.device.account, isNull);
      },
    );
  });

  group('kiosk sign-in', () {
    scenario(
      'scanning a saved kiosk waits for an explicit sign-in',
      api: church,
      account: sam.toJson(),
      (phone) async {
        await phone.scan(phone.api.code());
        expect(phone.signIn.urls, isEmpty);
        expect(phone.controller.page, Page.login);
        await phone.tap('Continue with Planning Center');
        expect(phone.signIn.scopes, [pcoIdentityScope]);
        expect(phone.controller.page, Page.timer);
      },
    );

    scenario(
      'opening a kiosk of the church uses the Planning Center account',
      api: church,
      account: sam.toJson(),
      (phone) async {
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.signIn.scopes, [pcoIdentityScope]);
        expect(phone.controller.page, Page.timer);
        expect(phone.controller.role, 'operator');
        final saved = phone.device.records.single;
        expect(saved.cookie, 'pc-session');
        expect(saved.planningCenter, isTrue);
        expect(SavedKiosk.fromJson(saved.toJson()).planningCenter, isTrue);
      },
    );

    scenario(
      'an address made for another certificate never opens',
      api: church,
      account: sam.toJson(),
      browser: () => PcoSignIn(
        openSession: (_) async => fail('The browser must stay closed.'),
      ),
      (phone) async {
        phone.api.signInId = 'another-certificate';
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.controller.page, Page.login);
        expect(
          find.textContaining('This sign-in belongs to another kiosk'),
          findsOneWidget,
        );
        expect(phone.api.paths, isNot(contains('auth/planning-center/finish')));
      },
    );

    scenario(
      'a kiosk without a church explains and asks for its account',
      api: () => ScanApi(signedIn: false),
      account: sam.toJson(),
      (phone) async {
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.signIn.urls, isEmpty);
        expect(find.text(kioskForm), findsOneWidget);
        await phone.submitAccount('Sign in');
        expect(phone.controller.page, Page.timer);
        expect(phone.device.records.single.planningCenter, isFalse);
      },
    );

    scenario(
      'not_connected falls back to the kiosk account',
      api: church,
      account: sam.toJson(),
      (phone) async {
        phone.api.startError = 'not_connected';
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.signIn.urls, isEmpty);
        expect(find.text(kioskForm), findsOneWidget);
        expect(find.text('Continue with Planning Center'), findsNothing);
        await phone.submitAccount('Sign in');
        expect(phone.controller.page, Page.timer);
      },
    );

    scenario(
      'other_church says so and keeps the kiosk account',
      api: church,
      account: sam.toJson(),
      (phone) async {
        phone.api.finishError = 'other_church';
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.controller.page, Page.login);
        expect(
          find.textContaining('belongs to another church'),
          findsOneWidget,
        );
        expect(phone.device.records.single.planningCenter, isFalse);
        await phone.submitAccount('Sign in');
        expect(phone.controller.page, Page.timer);
      },
    );

    scenario(
      'an ended session waits for a tap',
      api: church,
      account: sam.toJson(),
      (phone) async {
        await phone.controller.select(phone.api.kiosk);
        await phone.settle();
        expect(phone.signIn.urls, hasLength(1));
        phone.api.signedIn = false;
        await phone.tester.pump(const Duration(seconds: 5));
        await phone.settle();
        expect(phone.controller.page, Page.login);
        await phone.tester.pump(const Duration(seconds: 30));
        expect(phone.signIn.urls, hasLength(1));
        expect(find.byType(EditableText), findsNWidgets(2));
        await phone.tap('Continue with Planning Center');
        expect(phone.signIn.urls, hasLength(2));
        expect(phone.controller.page, Page.timer);
      },
    );

    scenario(
      'finding a kiosk again by itself never opens the browser',
      api: church,
      account: sam.toJson(),
      (phone) async {
        await phone.controller.select(phone.api.kiosk, automatic: true);
        await phone.settle();
        expect(phone.controller.page, Page.login);
        expect(phone.signIn.urls, isEmpty);
      },
    );
  });

  scenario(
    'settings show the person, and signing out ends their sessions',
    api: church,
    account: sam.toJson(),
    (phone) async {
      await phone.controller.select(phone.api.kiosk);
      await phone.settle();
      await phone.controller.findKiosks();
      await phone.settle();
      await phone.tester.tap(find.byTooltip('App preferences'));
      await phone.settle();
      expect(find.text('Sam Example'), findsOneWidget);
      expect(find.text('Example Church'), findsOneWidget);
      await phone.tap('Sign out and use local only');
      await phone.tap('Sign out');
      expect(phone.device.account, isEmpty);
      expect(phone.device.records.single.cookie, isNull);
      expect(find.text('Local only'), findsOneWidget);
      await phone.tap('Sign in with Planning Center');
      expect(phone.device.account, sam.toJson());
      expect(find.text('Sam Example'), findsOneWidget);
    },
  );

  scenario(
    'signing out keeps a kiosk account session',
    api: ScanApi.new,
    account: sam.toJson(),
    (phone) async {
      await phone.controller.continueLocal();
      expect(phone.device.records.single.cookie, 'synthetic');
    },
  );
}
