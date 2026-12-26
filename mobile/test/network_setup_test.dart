import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/widgets.dart' hide Page;
import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/bluetooth.dart';
import 'package:servicetimer/src/controller.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/production.dart';

import 'scan_sign_in_test.dart' show Phone, ScanApi;

const bluetoothOff = ApiException(
  503,
  'Bluetooth is off. Turn it on and try again. You can also connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.',
  code: 'bluetooth',
);
const wifiPassword = 'synthetic-wifi';

class FakeLink implements BluetoothLink {
  FakeLink(this.radio);
  final FakeBluetooth radio;
  bool open = true;
  int resumed = 0;
  @override
  Uri get address => Uri.parse('https://127.0.0.1:50123');
  @override
  Duration get alive => Duration.zero;
  @override
  Future<void> start() async {}
  @override
  Future<void> resume() async => resumed++;
  @override
  Future<void> close() async => open = false;
}

/// A radio that sees the kiosks in [near] as soon as a search starts.
class FakeBluetooth extends BluetoothPlatform {
  FakeBluetooth([this.near = const {}]);
  Map<String, String> near;
  ApiException? problem;
  int searches = 0;
  bool searching = false;
  final List<FakeLink> links = [];
  final _events = StreamController<Json>.broadcast();
  @override
  Stream<Json> get events => _events.stream;
  @override
  Future<void> startScan() async {
    if (problem case final problem?) throw problem;
    searches++;
    searching = true;
    near.forEach((id, name) => _events.add({'found': id, 'name': name}));
  }

  @override
  Future<void> stopScan() async => searching = false;
  @override
  Future<BluetoothLink> open(String device) async {
    links.add(FakeLink(this));
    return links.last;
  }
}

/// A Linux kiosk that offers network setup.
class NetworkApi extends ScanApi {
  NetworkApi({
    super.needsSetup,
    super.signedIn,
    super.connected,
    this.hasScreen = true,
    this.overHotspot = false,
    this.canReachVenue = false,
  });
  final bool hasScreen, overHotspot;
  static final venue = Uri.parse('https://192.0.2.20:8443');
  static final hotspotAddress = Uri.parse('https://10.42.0.1:8443');

  /// Whether this phone is on the network that the kiosk joins.
  bool canReachVenue;
  bool online = false, ready = true;

  /// How many of the next requests get no answer.
  int drops = 0;

  /// The code on the screen is newer than the scanned one.
  bool oldCode = false;
  String? error;

  /// Holds the answer to a join until it completes.
  Completer<void>? slow;

  /// What happens to the next attempts to join: null works.
  final List<Object?> joins = [];
  Uint8List der = Uint8List.fromList([1, 2, 3]);
  final List<(String, Uri, Json?, String?)> requests = [];
  Uri? joinedFrom;
  FakeBluetooth? radio;

  late final name = bluetoothName(kiosk.id);

  @override
  String code({bool setup = false}) => Uri(
    scheme: 'servicetimer',
    host: 'pair',
    queryParameters: {
      if (overHotspot) 'address': '$hotspotAddress',
      if (!overHotspot) 'bluetooth': '1',
      'id': kiosk.id,
      'networkToken': 'N' * 43,
      if (setup) 'setupToken': 'A' * 43,
    },
  ).toString();

  @override
  Future<Kiosk> inspect(Uri address, String name) async {
    final here = address.host == '127.0.0.1'
        ? radio?.links.lastOrNull?.open == true
        : address == hotspotAddress
        ? overHotspot && !online
        : address == venue && online && canReachVenue;
    if (!here || drops > 0 && drops-- > 0) {
      throw const SocketException('Synthetic silence');
    }
    return Kiosk(name: name, address: address, der: der);
  }

  Json get state => {
    'online': online,
    'mode': online ? null : (overHotspot ? 'hotspot' : 'bluetooth'),
    'ssid': online ? 'Church' : null,
    'error': error,
    'networks': [
      {'ssid': 'Lobby', 'signal': 30, 'secured': false},
      {'ssid': 'Church', 'signal': 80, 'secured': true},
      {'ssid': 'Church', 'signal': 40, 'secured': true},
    ],
    'addresses': [if (online) '$venue'],
  };

  @override
  Future<ApiResult> request(
    Kiosk target,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    requests.add((path, target.address, body, networkToken));
    await inspect(target.address, target.name);
    final nearby = target.address != venue;
    final claim = !hasScreen && needsSetup && ready && nearby;
    switch (path) {
      case 'auth/status':
        final answer = await super.request(target, path, cookie: cookie);
        return ApiResult({
          ...answer.json,
          if (!online || needsSetup) 'networkSetup': true,
          if (claim) 'nearbySetup': true,
        }, null);
      case 'auth/setup' when body!['setupToken'] == null && !claim:
        throw const ApiException(403, 'Scan the code on the kiosk.');
      case 'network' || 'network/join':
        if (oldCode || networkToken != 'N' * 43 && !claim && cookie == null) {
          throw const ApiException(401, 'authentication required');
        }
        if (path == 'network') return ApiResult(state, null);
        await slow?.future;
        final result = joins.isEmpty ? null : joins.removeAt(0);
        if (result is String) {
          error = result;
          if (!overHotspot) throw ApiException(502, result);
          return const ApiResult({'accepted': true}, null);
        }
        if (result is Exception) throw result;
        online = true;
        error = null;
        if (overHotspot) return const ApiResult({'accepted': true}, null);
        return ApiResult(state, null);
    }
    return super.request(target, path, body: body, cookie: cookie);
  }

  Iterable<String> get asked => requests.map((r) => r.$1);
  Uri lastAddress(String path) =>
      requests.lastWhere((request) => request.$1 == path).$2;
}

/// A device on the building network that claims to be a new kiosk.
class BuildingNetworkClaim extends NetworkApi {
  BuildingNetworkClaim() : super(hasScreen: false, canReachVenue: true) {
    online = true;
    ready = false;
  }

  @override
  Future<ApiResult> request(
    Kiosk target,
    String path, {
    Json? body,
    String? cookie,
    String? networkToken,
  }) async {
    final result = await super.request(
      target,
      path,
      body: body,
      cookie: cookie,
      networkToken: networkToken,
    );
    return path == 'auth/status' && target.address == NetworkApi.venue
        ? ApiResult({...result.json, 'nearbySetup': true}, null)
        : result;
  }
}

void main() {
  test('kiosk codes with and without the new fields', () {
    final id = Uri.encodeQueryComponent(base64Encode(List.filled(32, 1)));
    PairingLocator parse(String fields) =>
        PairingLocator.parse('servicetimer://pair?id=$id$fields');
    final old = parse('&address=https://hall.local&setupToken=${'A' * 43}');
    expect(old.bluetooth, isFalse);
    expect(old.networkToken, isNull);
    expect(old.setupToken, 'A' * 43);
    final offline = parse('&bluetooth=1&networkToken=${'N' * 43}');
    expect(offline.addresses, isEmpty);
    expect(offline.bluetooth, isTrue);
    expect(offline.networkToken, 'N' * 43);
    for (final wrong in [
      '',
      '&bluetooth=0',
      '&networkToken=${'N' * 43}',
      '&bluetooth=1&networkToken=short',
      '&bluetooth=1&networkToken=${'N' * 43}&networkToken=${'M' * 43}',
      '&bluetooth=1&address=http://hall.local',
    ]) {
      expect(() => parse(wrong), throwsFormatException, reason: wrong);
    }
  });

  test('a network answer keeps each name once and ignores bad addresses', () {
    final network = KioskNetwork({
      'online': true,
      'networks': [
        {'ssid': 'Weak', 'signal': 10},
        {'ssid': 'Hall', 'signal': 20},
        {'ssid': 'Hall', 'signal': 70, 'secured': false},
        {'ssid': ''},
      ],
      'addresses': ['http://plain.local', 5, 'https://192.0.2.20:8443'],
    });
    expect(network.networks.map((n) => n.ssid), ['Hall', 'Weak']);
    expect(network.networks.first.secured, isFalse);
    expect(network.networks.last.secured, isTrue);
    expect(network.addresses, [Uri.parse('https://192.0.2.20:8443')]);
  });

  late FakeBluetooth radio;
  void scenario(
    String name,
    NetworkApi api,
    Future<void> Function(Phone phone) run, {
    bool paired = false,
    Map<String, String>? near,
  }) => testWidgets(name, (tester) async {
    radio = FakeBluetooth(near ?? {'device': api.name});
    api.radio = radio;
    final phone = Phone(tester, api, paired: paired, bluetooth: radio);
    await phone.open();
    await run(phone);
    final stored = jsonEncode([
      for (final kiosk in phone.device.records) kiosk.toJson(),
      phone.controller.diagnostics,
    ]);
    for (final secret in [wifiPassword, 'N' * 43, 'A' * 43, '127.0.0.1']) {
      expect(stored, isNot(contains(secret)));
    }
    await phone.close();
    expect(radio.links.where((link) => link.open), isEmpty);
    expect(radio.searching, isFalse);
  });

  Future<void> choose(Phone phone) async {
    await phone.tap('Church');
    await phone.tester.enterText(find.byType(EditableText), wifiPassword);
    await phone.settle();
    await phone.tap('Connect kiosk to Wi-Fi');
  }

  group('a code on the screen', () {
    scenario(
      'leads through Wi-Fi, administrator and sign-in over Bluetooth',
      NetworkApi(needsSetup: true),
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code(setup: true));
        expect(phone.controller.page, Page.network);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
        expect(find.text('Church'), findsOneWidget);
        expect(find.text('Strong signal · Password needed'), findsOneWidget);
        expect(find.text('Weak signal · Open network'), findsOneWidget);
        await choose(phone);
        expect(find.text('The kiosk is connected'), findsOneWidget);
        expect(find.textContaining('continues over Bluetooth'), findsOneWidget);
        expect(api.requests.last.$2.host, '127.0.0.1');
        await phone.tap('Continue');
        expect(find.text('Create administrator'), findsOneWidget);
        await phone.submitAccount('Create account');
        expect(phone.controller.page, Page.timer);
        expect(phone.signIn.urls, isEmpty);
        await phone.tap('Sign in to Planning Center');
        expect(phone.signIn.urls, hasLength(1));
        expect(api.lastAddress('pco/oauth/finish').host, '127.0.0.1');
        expect(phone.device.records.single.address, NetworkApi.venue);
        expect(find.textContaining('Bluetooth'), findsWidgets);
      },
    );

    scenario(
      'moves to the network as soon as this phone reaches it',
      NetworkApi(needsSetup: true, canReachVenue: true),
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code(setup: true));
        await choose(phone);
        expect(find.textContaining('continues over Bluetooth'), findsNothing);
        expect(radio.links.single.open, isFalse);
        await phone.tap('Continue');
        await phone.submitAccount('Create account');
        expect(phone.controller.page, Page.timer);
        expect(api.lastAddress('auth/setup'), NetworkApi.venue);
      },
    );

    scenario(
      'rescues a kiosk that has an administrator without its password',
      NetworkApi(connected: true)..joins.add('Wrong Wi-Fi password.'),
      paired: true,
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code());
        await choose(phone);
        expect(find.text('Wrong Wi-Fi password.'), findsOneWidget);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
        await choose(phone);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.timer);
        expect(api.asked, isNot(contains('auth/login')));
        expect(
          api.requests
              .where((r) => r.$1.startsWith('network'))
              .map((r) => r.$4),
          everyElement('N' * 43),
        );
        expect(phone.device.records.single.address, NetworkApi.venue);
      },
    );

    scenario(
      'rescues it from a phone that never used the kiosk',
      NetworkApi(connected: true),
      (phone) async {
        await phone.scan(phone.api.code());
        await choose(phone);
        await phone.tap('Continue');
        expect(find.text('Match the TV'), findsOneWidget);
        await phone.tap('They match');
        expect(phone.device.records.single.address, NetworkApi.venue);
      },
    );

    scenario('takes the name of a hidden network', NetworkApi(), (phone) async {
      await phone.scan(phone.api.code());
      await phone.tap('Another network');
      await phone.tester.enterText(find.byType(EditableText).first, 'Hidden');
      await phone.tester.enterText(
        find.byType(EditableText).last,
        wifiPassword,
      );
      await phone.settle();
      await phone.tap('Connect kiosk to Wi-Fi');
      final api = phone.api as NetworkApi;
      expect(api.requests.lastWhere((r) => r.$1 == 'network/join').$3, {
        'ssid': 'Hidden',
        'password': wifiPassword,
      });
    });

    scenario(
      'asks how it went when Bluetooth drops while the kiosk joins',
      NetworkApi(needsSetup: true)
        ..joins.addAll([const SocketException('Synthetic drop')]),
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code(setup: true));
        await choose(phone);
        expect(find.text(bluetoothLost), findsOneWidget);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
        expect(api.asked.where((path) => path == 'network/join'), hasLength(1));
        // This time the kiosk joins although its answer is lost.
        api.joins.add(const SocketException('Synthetic drop'));
        api.online = true;
        await choose(phone);
        expect(find.text('The kiosk is connected'), findsOneWidget);
      },
    );

    scenario(
      'needs no pairing and survives the drop after refusing it',
      NetworkApi(),
      (phone) async {
        final api = phone.api as NetworkApi..drops = 1;
        await phone.scan(api.code());
        expect(phone.controller.page, Page.network);
        expect(find.textContaining('No pairing is needed'), findsOneWidget);
        api.drops = 1;
        await phone.tap('Search again');
        expect(find.text(bluetoothLost), findsNothing);
        // It does not try for ever.
        api.drops = 2;
        await phone.tap('Search again');
        expect(find.text(bluetoothLost), findsOneWidget);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
      },
    );

    scenario('asks for the newest code when it is too old', NetworkApi(), (
      phone,
    ) async {
      final api = phone.api as NetworkApi;
      await phone.scan(api.code());
      api.oldCode = true;
      await choose(phone);
      expect(find.textContaining('This code is too old'), findsOneWidget);
    });

    scenario('explains that Bluetooth is off', NetworkApi(), (phone) async {
      radio.problem = bluetoothOff;
      await phone.scan(phone.api.code());
      expect(phone.controller.page, Page.kiosks);
      expect(find.textContaining('Bluetooth is off'), findsOneWidget);
      expect(find.textContaining('Ethernet cable'), findsOneWidget);
    });

    scenario(
      'explains that the kiosk is out of range',
      NetworkApi(),
      near: {'other': 'Service Timer FFFF'},
      (phone) async {
        await phone.scan(phone.api.code());
        expect(phone.controller.busy, isTrue);
        await phone.tester.pump(const Duration(seconds: 15));
        await phone.settle();
        expect(find.textContaining('not found over Bluetooth'), findsOneWidget);
        expect(radio.links, isEmpty);
      },
    );

    scenario('refuses another kiosk with the same name', NetworkApi(), (
      phone,
    ) async {
      final api = phone.api as NetworkApi..der = Uint8List.fromList([9]);
      await phone.scan(api.code());
      expect(find.textContaining('Could not verify'), findsOneWidget);
      expect(api.requests, isEmpty);
    });

    scenario('leaving the page ends Bluetooth', NetworkApi(), (phone) async {
      await phone.scan(phone.api.code());
      expect(radio.links.single.open, isTrue);
      await phone.tester.tap(find.byTooltip('Switch kiosk'));
      await phone.settle();
      expect(phone.controller.page, Page.kiosks);
      expect(radio.links.single.open, isFalse);
    });

    scenario('the page survives the background', NetworkApi(), (phone) async {
      await phone.scan(phone.api.code());
      await phone.controller.lifecycle(false);
      await phone.controller.lifecycle(true);
      await phone.settle();
      expect(phone.controller.page, Page.network);
      expect(radio.links.single.resumed, 1);
      await choose(phone);
      expect(find.text('The kiosk is connected'), findsOneWidget);
    });

    scenario(
      'the background during a join reopens the link afterwards',
      NetworkApi(),
      (phone) async {
        final api = phone.api as NetworkApi..slow = Completer();
        await phone.scan(api.code());
        await choose(phone);
        expect(phone.controller.busy, isTrue);
        await phone.controller.lifecycle(false);
        await phone.controller.lifecycle(true);
        expect(radio.links.single.resumed, 0);
        api.slow!.complete();
        await phone.settle();
        expect(radio.links.single.resumed, 1);
        expect(find.text('The kiosk is connected'), findsOneWidget);
      },
    );

    scenario('the code for the setup Wi-Fi itself is explained', NetworkApi(), (
      phone,
    ) async {
      await phone.scan('WIFI:T:WPA;S:ServiceTimer-1;P:synthetic;;');
      expect(find.textContaining('scan the second code'), findsOneWidget);
      expect(phone.api.paths, isEmpty);
    });
  });

  group('the setup Wi-Fi of the kiosk', () {
    scenario(
      'closes, returns with the reason, and closes again',
      NetworkApi(connected: true, overHotspot: true, canReachVenue: true)
        ..joins.add('Wrong Wi-Fi password.'),
      paired: true,
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code());
        expect(find.textContaining('before it opened'), findsOneWidget);
        expect(find.text(api.name), findsOneWidget);
        await choose(phone);
        // The kiosk answers on its own Wi-Fi again and says why.
        expect(find.text('Wrong Wi-Fi password.'), findsOneWidget);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
        await choose(phone);
        expect(find.text('Join Church on this phone'), findsOneWidget);
        expect(find.textContaining('setup Wi-Fi returns'), findsOneWidget);
        phone.controller.manualAddress('${NetworkApi.venue}');
        await phone.settle();
        expect(find.text('The kiosk is connected'), findsOneWidget);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.timer);
        expect(radio.searches, 0);
      },
    );

    scenario(
      'closes for a moment before the password was sent',
      NetworkApi(overHotspot: true),
      (phone) async {
        final api = phone.api as NetworkApi;
        await phone.scan(api.code());
        expect(find.textContaining('No pairing is needed'), findsNothing);
        api.drops = 1;
        await choose(phone);
        expect(find.textContaining('closed for a moment'), findsOneWidget);
        expect(find.text('Choose Wi-Fi for the kiosk'), findsOneWidget);
        expect(api.asked, isNot(contains('network/join')));
        // The phone is back on it.
        await choose(phone);
        expect(find.text('Join Church on this phone'), findsOneWidget);
      },
    );

    scenario(
      'may close before its answer arrives',
      NetworkApi(overHotspot: true)
        ..joins.add(const SocketException('Synthetic drop')),
      (phone) async {
        await phone.scan(phone.api.code());
        await choose(phone);
        expect(find.text('Join Church on this phone'), findsOneWidget);
      },
    );
  });

  group('a kiosk without a screen', () {
    Future<void> open(Phone phone) async {
      await phone.tap('Set up a kiosk without a screen');
      await phone.tap((phone.api as NetworkApi).name);
    }

    scenario(
      'asks first, then Wi-Fi, then the administrator, with no code',
      NetworkApi(needsSetup: true, hasScreen: false, canReachVenue: true),
      (phone) async {
        final api = phone.api as NetworkApi;
        await open(phone);
        expect(find.text('Set up ${api.name}?'), findsOneWidget);
        expect(radio.links, isEmpty);
        await phone.tap('Cancel');
        expect(radio.links, isEmpty);
        await phone.tap(api.name);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.network);
        await choose(phone);
        await phone.tap('Continue');
        expect(find.text('Create administrator'), findsOneWidget);
        await phone.submitAccount('Create account');
        // Only a nearby phone may do that, so it stayed on Bluetooth.
        final setup = api.requests.singleWhere((r) => r.$1 == 'auth/setup');
        expect(setup.$2.host, '127.0.0.1');
        expect(setup.$3, isNot(contains('setupToken')));
        expect(api.requests.map((r) => r.$4), everyElement(isNull));
        expect(phone.controller.page, Page.timer);
        expect(api.lastAddress('state'), NetworkApi.venue);
        expect(phone.signIn.urls, isEmpty);
        await phone.tap('Sign in to Planning Center');
        expect(phone.signIn.urls, hasLength(1));
        expect(phone.device.records.single.address, NetworkApi.venue);
      },
    );

    scenario(
      'does not list a kiosk on the building network as one to set up',
      BuildingNetworkClaim(),
      near: const {},
      (phone) async {
        phone.controller.manualAddress('${NetworkApi.venue}');
        await phone.settle();
        await phone.tap('Set up a kiosk without a screen');
        expect(phone.controller.page, Page.nearby);
        expect(
          (phone.api as NetworkApi).requests.map((r) => r.$2),
          contains(NetworkApi.venue),
        );
        expect(phone.controller.nearby, isEmpty);
      },
    );

    scenario(
      'explains when the time without a code is over',
      NetworkApi(needsSetup: true, hasScreen: false)..ready = false,
      (phone) async {
        await open(phone);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.nearby);
        expect(
          find.textContaining('turn the kiosk off and on'),
          findsOneWidget,
        );
      },
    );

    scenario(
      'explains when that time ends during the setup',
      NetworkApi(needsSetup: true, hasScreen: false),
      (phone) async {
        final api = phone.api as NetworkApi;
        await open(phone);
        await phone.tap('Continue');
        api.ready = false;
        await choose(phone);
        expect(find.textContaining('without a code is over'), findsOneWidget);
        api.ready = true;
        await choose(phone);
        await phone.tap('Continue');
        api.ready = false;
        await phone.submitAccount('Create account');
        expect(find.textContaining('without a code is over'), findsOneWidget);
      },
    );

    scenario(
      'never offers a password to a kiosk that this phone does not know',
      NetworkApi(hasScreen: false, signedIn: false),
      (phone) async {
        await open(phone);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.nearby);
        expect(find.textContaining('has not used it before'), findsOneWidget);
        expect((phone.api as NetworkApi).asked, ['auth/status']);
      },
    );

    scenario(
      'a known kiosk asks for its administrator before the network',
      NetworkApi(hasScreen: false, signedIn: false, connected: true),
      paired: true,
      (phone) async {
        final api = phone.api as NetworkApi;
        await open(phone);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.login);
        expect(find.textContaining('until the kiosk has a network'), findsOne);
        await phone.submitAccount('Sign in');
        expect(phone.controller.page, Page.network);
        await choose(phone);
        await phone.tap('Continue');
        expect(phone.controller.page, Page.timer);
        expect(api.asked.where((path) => path == 'auth/login'), hasLength(1));
      },
    );

    scenario(
      'on its own Wi-Fi the administrator comes before the network',
      NetworkApi(
        needsSetup: true,
        hasScreen: false,
        overHotspot: true,
        canReachVenue: true,
      ),
      near: const {},
      (phone) async {
        final api = phone.api as NetworkApi;
        radio.problem = bluetoothOff;
        await phone.tap('Set up a kiosk without a screen');
        expect(find.textContaining('Bluetooth is off'), findsOneWidget);
        await phone.tap(api.name);
        await phone.tap('Continue');
        expect(find.text('Create administrator'), findsOneWidget);
        await phone.submitAccount('Create account');
        expect(phone.controller.page, Page.network);
        await choose(phone);
        expect(find.text('Join Church on this phone'), findsOneWidget);
      },
    );

    scenario(
      'the search stops in the background and starts again',
      NetworkApi(hasScreen: false),
      (phone) async {
        await phone.tap('Set up a kiosk without a screen');
        expect(radio.searching, isTrue);
        await phone.controller.lifecycle(false);
        expect(radio.searching, isFalse);
        await phone.controller.lifecycle(true);
        await phone.settle();
        expect(radio.searches, 2);
        expect(find.text((phone.api as NetworkApi).name), findsOneWidget);
      },
    );
  });

  scenario(
    'a paired kiosk that does not answer offers its code or a nearby search',
    NetworkApi(hasScreen: false),
    paired: true,
    (phone) async {
      await phone.tester.pump(const Duration(seconds: 7));
      await phone.settle();
      await phone.tap('Offline · Tap for help');
      expect(find.text('Scan the code on its screen'), findsOneWidget);
      await phone.tap('Find it nearby');
      expect(phone.controller.page, Page.nearby);
      expect(find.text((phone.api as NetworkApi).name), findsOneWidget);
    },
  );
}
