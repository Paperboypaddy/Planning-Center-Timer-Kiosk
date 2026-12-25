import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:servicetimer/main.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/bluetooth.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/operator.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';

import 'operator_test.dart' show FakeOperatorPlatform, TestDevice;

/// A camera that reports whichever code the test shows it.
class FakeCamera extends MobileScannerPlatform {
  final codes = StreamController<BarcodeCapture?>.broadcast();
  void show(String code) => codes.add(
    BarcodeCapture(
      barcodes: [Barcode(rawValue: code, format: BarcodeFormat.qrCode)],
    ),
  );
  @override
  Stream<BarcodeCapture?> get barcodesStream => codes.stream;
  @override
  Stream<TorchState> get torchStateStream => const Stream.empty();
  @override
  Stream<double> get zoomScaleStateStream => const Stream.empty();
  @override
  Widget buildCameraView() => const SizedBox();
  @override
  Future<MobileScannerViewAttributes> start(StartOptions startOptions) async =>
      const MobileScannerViewAttributes(
        cameraDirection: CameraFacing.back,
        currentTorchMode: TorchState.unavailable,
        size: Size(300, 300),
      );
  @override
  Future<void> stop() async {}
  @override
  Future<void> pause() async {}
  @override
  Future<void> dispose() async {}
  @override
  Future<void> updateScanWindow(Rect? window) async {}
}

/// Stands in for the browser. The real URL checks have their own tests.
class FakeSignIn extends PcoSignIn {
  final List<String> urls = [], scopes = [];
  bool cancel = false;
  Completer<void>? browser;
  @override
  Future<Json> authorize(
    String rawUrl, {
    required String scope,
    ({String binding, String kioskId})? proof,
  }) async {
    urls.add(rawUrl);
    scopes.add(scope);
    await browser?.future;
    if (cancel) {
      throw const ApiException(
        400,
        'Planning Center sign-in was canceled. Sign in when you are ready.',
      );
    }
    return {'code': 'synthetic-code', 'state': 'synthetic-state'};
  }
}

class ScanApi implements KioskApi {
  ScanApi({
    this.role = 'admin',
    this.connected = false,
    this.demo = false,
    this.needsSetup = false,
    this.hotspot = false,
    this.signedIn = true,
    this.planningCenter = false,
  });
  final String role;
  final bool demo;
  bool connected, needsSetup, hotspot, signedIn;

  /// The kiosk belongs to a church and accepts its Planning Center accounts.
  bool planningCenter;

  /// Error codes for the next Planning Center sign-in to this kiosk.
  String? startError, finishError;

  /// The certificate id that the kiosk names in its sign-in address.
  late String signInId = kiosk.id;
  final List<String> paths = [];
  final kiosk = Kiosk(
    name: 'Hall',
    address: Uri.parse('https://hall.local'),
    der: Uint8List.fromList([1, 2, 3]),
  );
  Json get account => {
    'account': {'username': 'Person', 'role': role},
  };

  String code({bool setup = false}) => Uri(
    scheme: 'servicetimer',
    host: 'pair',
    queryParameters: {
      'address': '${kiosk.address}',
      'id': kiosk.id,
      if (setup) 'setupToken': 'A' * 43,
    },
  ).toString();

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
    paths.add(path);
    switch (path) {
      case 'auth/status':
        return ApiResult({
          'authenticated': !needsSetup && signedIn,
          'setupRequired': needsSetup,
          'planningCenter': planningCenter,
          if (needsSetup) 'setupTokenRequired': true,
          if (!needsSetup && signedIn) ...account,
        }, null);
      case 'auth/setup' || 'auth/login':
        needsSetup = false;
        signedIn = true;
        return ApiResult({'authenticated': true, ...account}, 'session');
      case 'auth/planning-center/start':
        if (startError case final code?) {
          throw ApiException(409, 'Synthetic refusal', code: code);
        }
        final binding = 'd' * 43;
        return ApiResult({
          'binding': binding,
          'url': Uri.https('api.planningcenteronline.com', '/oauth/authorize', {
            'client_id': pcoClientId,
            'redirect_uri': pcoCallback,
            'response_type': 'code',
            'scope': pcoIdentityScope,
            'state': pcoChallenge('$binding.$signInId'),
            'nonce': 'c' * 43,
            'code_challenge': 'b' * 43,
            'code_challenge_method': 'S256',
          }).toString(),
        }, null);
      case 'auth/planning-center/finish':
        if (finishError case final code?) {
          throw ApiException(
            403,
            'This kiosk belongs to another church. Use a Planning Center account from that church, or a kiosk account.',
            code: code,
          );
        }
        signedIn = true;
        return ApiResult({'authenticated': true, ...account}, 'pc-session');
      case 'auth/logout':
        signedIn = false;
        return const ApiResult({'ok': true}, null);
      case 'pairing/start':
        return ApiResult({
          'id': 'pair',
          'nonce': base64Encode([1, 2, 3]),
          'ttl': 30000,
        }, null);
      case 'state':
        return ApiResult({
          'services': <Json>[],
          'capabilities': {
            'productionSuite': 1,
            'pcoOAuth': demo ? 0 : 1,
            if (demo) 'demoHost': 1,
          },
          if (hotspot) 'wifi': {'setupHotspot': true},
        }, null);
      case 'pco/status':
        return ApiResult({'connected': connected}, null);
      case 'pco/oauth/start':
        return const ApiResult({'url': 'https://sign-in.invalid'}, null);
      case 'pco/oauth/finish':
        connected = true;
        return const ApiResult({'connected': true}, null);
      case 'pco/oauth/disconnect':
        connected = false;
        return const ApiResult({'connected': false}, null);
      case 'wifi/handover':
        hotspot = false;
        return const ApiResult({'accepted': true}, null);
      case 'timer':
        if (!signedIn) throw const ApiException(401, 'Sign in again.');
        return ApiResult({
          'revision': 'r0',
          'index': -1,
          'items': <Json>[],
          'now': 0,
          'connected': true,
          'capabilities': {'productionSuite': 1},
          ...account,
        }, null);
    }
    return const ApiResult({}, null);
  }
}

class Phone {
  Phone(
    this.tester,
    this.api, {
    bool paired = true,
    Json? account = const {},
    PcoSignIn? browser,
    PcoAccount? pcoAccount,
    BluetoothPlatform? bluetooth,
  }) : device = TestDevice(api.kiosk) {
    if (!paired) device.records = [];
    device.account = account;
    controller = TimerController(
      api,
      device,
      operatorSettings: settings,
      pcoSignIn: browser ?? signIn,
      pcoAccount: pcoAccount,
      bluetooth: bluetooth,
    );
    MobileScannerPlatform.instance = camera;
  }
  final WidgetTester tester;
  final ScanApi api;
  final TestDevice device;
  final settings = OperatorSettings(platform: FakeOperatorPlatform());
  final signIn = FakeSignIn();
  final camera = FakeCamera();
  late final TimerController controller;

  Future<void> open() async {
    tester.view.physicalSize = const Size(900, 2400);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ServiceTimerApp(controller: controller));
    await settle();
  }

  // The scan screen and an active search animate, so settle in fixed steps.
  Future<void> settle() async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> tap(String text) async {
    await tester.ensureVisible(find.text(text).last);
    await tester.tap(find.text(text).last);
    await settle();
  }

  Future<void> scan(String code) async {
    await tap('Scan kiosk QR');
    camera.show(code);
    await settle();
  }

  Future<void> submitAccount(String button) async {
    await tester.enterText(find.byType(EditableText).first, 'Person');
    await tester.enterText(find.byType(EditableText).last, 'synthetic-pass');
    await tap(button);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  }
}

void main() {
  void scenario(
    String name,
    ScanApi api,
    Future<void> Function(Phone phone) run, {
    bool paired = true,
  }) => testWidgets(name, (tester) async {
    final phone = Phone(tester, api, paired: paired);
    await phone.open();
    await run(phone);
    await phone.close();
  });

  scenario(
    'a first-run code leads through the account to sign-in and services',
    ScanApi(needsSetup: true),
    paired: false,
    (phone) async {
      await phone.scan(phone.api.code(setup: true));
      expect(phone.controller.page, Page.login);
      expect(phone.signIn.urls, isEmpty);
      await phone.submitAccount('Create account');
      expect(phone.signIn.urls, ['https://sign-in.invalid']);
      expect(phone.signIn.scopes, [pcoConnectScope]);
      expect(phone.controller.pcoConnected, isTrue);
      expect(find.text('Import from Planning Center'), findsOneWidget);
    },
  );

  scenario(
    'a later code signs in after the five symbols and the account',
    ScanApi(signedIn: false),
    paired: false,
    (phone) async {
      await phone.scan(phone.api.code());
      expect(find.text('Match the TV'), findsOneWidget);
      await phone.tap('They match');
      expect(phone.controller.page, Page.login);
      expect(phone.signIn.urls, isEmpty);
      await phone.submitAccount('Sign in');
      expect(phone.signIn.urls, hasLength(1));
      expect(find.text('Import from Planning Center'), findsOneWidget);
    },
  );

  scenario(
    'a later code for a kiosk with a saved session signs in',
    ScanApi(),
    (phone) async {
      await phone.scan(phone.api.code());
      expect(phone.signIn.urls, hasLength(1));
      expect(find.text('Import from Planning Center'), findsOneWidget);
    },
  );

  scenario('canceling stops there and offers another try', ScanApi(), (
    phone,
  ) async {
    phone.signIn.cancel = true;
    await phone.scan(phone.api.code());
    expect(phone.signIn.urls, hasLength(1));
    expect(find.textContaining('sign-in was canceled'), findsOneWidget);
    // Polling, backgrounding and reopening the kiosk never start it again.
    await phone.tester.pump(const Duration(seconds: 10));
    await phone.controller.lifecycle(false);
    await phone.controller.lifecycle(true);
    await phone.settle();
    await phone.controller.findKiosks();
    await phone.controller.select(phone.api.kiosk);
    await phone.settle();
    expect(phone.controller.page, Page.timer);
    expect(phone.signIn.urls, hasLength(1));
    phone.signIn.cancel = false;
    await phone.tap('Sign in to Planning Center');
    expect(phone.signIn.urls, hasLength(2));
    expect(find.text('Import from Planning Center'), findsOneWidget);
  });

  for (final (name, api) in [
    ('an operator', ScanApi(role: 'operator')),
    ('a viewer', ScanApi(role: 'viewer')),
    ('a connected kiosk', ScanApi(connected: true)),
    ('a demo kiosk', ScanApi(demo: true)),
  ]) {
    scenario('scanning does not start sign-in for $name', api, (phone) async {
      await phone.scan(phone.api.code());
      expect(phone.controller.page, Page.timer);
      expect(phone.signIn.urls, isEmpty);
      expect(phone.api.paths, isNot(contains('pco/oauth/start')));
    });
  }

  scenario('opening a saved kiosk without a scan never signs in', ScanApi(), (
    phone,
  ) async {
    await phone.controller.select(phone.api.kiosk);
    await phone.settle();
    expect(phone.controller.page, Page.timer);
    expect(phone.signIn.urls, isEmpty);
  });

  scenario(
    'backing out of a scan forgets it before an ordinary sign-in',
    ScanApi(signedIn: false),
    (phone) async {
      await phone.scan(phone.api.code());
      expect(phone.controller.page, Page.login);
      await phone.controller.findKiosks();
      await phone.controller.select(phone.api.kiosk);
      await phone.settle();
      await phone.submitAccount('Sign in');
      expect(phone.controller.page, Page.timer);
      expect(phone.signIn.urls, isEmpty);
    },
  );

  scenario(
    'disconnecting later does not reuse an earlier scan',
    ScanApi(connected: true),
    (phone) async {
      await phone.scan(phone.api.code());
      expect(await phone.controller.disconnectPlanningCenter(), isTrue);
      await phone.settle();
      expect(phone.signIn.urls, isEmpty);
    },
  );

  scenario(
    'a setup hotspot waits until the kiosk is on the venue Wi-Fi',
    ScanApi(needsSetup: true, hotspot: true),
    paired: false,
    (phone) async {
      await phone.scan(phone.api.code(setup: true));
      await phone.submitAccount('Create account');
      expect(phone.controller.page, Page.timer);
      expect(phone.signIn.urls, isEmpty);
      expect(
        await phone.controller.joinVenueWifi(phone.api.kiosk.id, 'Hall', ''),
        isTrue,
      );
      await phone.settle();
      await phone.controller.select(phone.api.kiosk);
      await phone.settle();
      expect(phone.signIn.urls, hasLength(1));
    },
  );

  scenario(
    'a lock during sign-in holds the code until the app is unlocked',
    ScanApi(),
    (phone) async {
      await phone.settings.setBiometricEnabled(true);
      phone.signIn.browser = Completer();
      await phone.scan(phone.api.code());
      expect(phone.signIn.urls, hasLength(1));
      phone.settings.lock();
      phone.signIn.browser!.complete();
      await phone.settle();
      expect(phone.api.paths, isNot(contains('pco/oauth/finish')));
      await phone.settings.unlock();
      await phone.settle();
      expect(phone.api.paths, contains('pco/oauth/finish'));
      expect(find.text('Import from Planning Center'), findsOneWidget);
    },
  );
}
