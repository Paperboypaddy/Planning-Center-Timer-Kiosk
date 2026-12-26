part of 'controller.dart';

/// Where the person is while a kiosk gets its network.
enum NetworkStep { choose, handover, joined }

/// A kiosk that offers setup next to this phone, over Bluetooth or on its own
/// setup Wi-Fi. Nothing about it is verified until it opens.
class NearbyKiosk {
  const NearbyKiosk(this.name, {this.device, this.address});
  final String name;
  final String? device;
  final Uri? address;
}

/// Gives a kiosk its Wi-Fi. The contract with it is docs/NETWORK-SETUP.md. The
/// Wi-Fi password and the tokens stay in memory and never reach a log.
extension NetworkSetup on TimerController {
  bool get overBluetooth => _link != null;

  /// Reaches a scanned kiosk. If it offers network setup, that page opens and
  /// this returns null. Otherwise it returns the code to continue with.
  Future<PairingLocator?> openScan(PairingLocator locator) async {
    if (!locator.bluetooth && locator.networkToken == null) return locator;
    if (busy || !_available || page != Page.kiosks || demoMode) return null;
    PairingLocator? next;
    await _action(() async {
      final stamp = _generation;
      var kiosk = await _reach(locator.id, locator.addresses);
      _still(stamp);
      if (kiosk == null && locator.bluetooth) {
        kiosk = await _findBluetooth(locator.id);
      }
      if (kiosk == null) {
        throw const ApiException(
          400,
          'Could not verify the kiosk identity from this QR code.',
        );
      }
      _networkToken = locator.networkToken;
      _scanned = locator;
      final target = kiosk;
      final status = await _again(() => api.request(target, 'auth/status'));
      _still(stamp);
      if (_networkToken != null && status.json['networkSetup'] == true) {
        final state = await _readNetwork(kiosk);
        // A phone on the kiosk's own network has nothing to choose.
        if (_link != null || !state.online) {
          return _showNetwork(kiosk, state);
        }
      }
      next = _nextLocator(kiosk);
    });
    if (next == null && page == Page.kiosks) await _closeLink();
    return next;
  }

  /// Looks for kiosks that can be set up without a code on a screen.
  Future<void> findNearby() async {
    if (busy || !_available || demoMode) return;
    if (page != Page.kiosks && page != Page.nearby) return;
    _scanGeneration++;
    _rescan?.cancel();
    _scanTimeout?.cancel();
    _queue.clear();
    unawaited(device.stopDiscovery().catchError((_) {}));
    page = Page.nearby;
    nearby = [];
    await _action(() async {
      final stamp = _generation;
      unawaited(_findOnHotspot(stamp));
      await _closeLink();
      unawaited(_nearbyEvents?.cancel());
      _nearbyEvents = bluetooth.events.listen((event) {
        if (event case {'found': final String device, 'name': final String name}
            when name.startsWith('Service Timer ')) {
          _addNearby(NearbyKiosk(name, device: device));
        }
      });
      await bluetooth.startScan();
      _still(stamp);
    });
  }

  void _addNearby(NearbyKiosk kiosk) {
    if (_disposed || page != Page.nearby) return;
    // The same kiosk may answer in both ways. Bluetooth survives the change of
    // networks.
    if (kiosk.device == null && nearby.any((k) => k.name == kiosk.name)) return;
    nearby = [
      ...nearby.where((other) => other.name != kiosk.name),
      kiosk,
    ].take(16).toList();
    notifyListeners();
  }

  /// A kiosk without Bluetooth opens its own Wi-Fi, which this phone may have
  /// joined already.
  Future<void> _findOnHotspot(int stamp) => Future.wait([
    for (final address in {
      ...online.values.map((kiosk) => kiosk.address),
      _hotspotAddress,
    })
      () async {
        try {
          final kiosk = await api.inspect(address, address.host);
          final status = await api.request(kiosk, 'auth/status');
          // Setup without a code is only for the kiosk's own Wi-Fi. A device on
          // the building network must not offer itself as a new kiosk.
          final open =
              status.json['nearbySetup'] == true &&
                  address == _hotspotAddress ||
              status.json['networkSetup'] == true &&
                  saved.containsKey(kiosk.id);
          if (stamp == _generation && open) {
            _addNearby(NearbyKiosk(bluetoothName(kiosk.id), address: address));
          }
        } catch (_) {
          // Nothing answers there.
        }
      }(),
  ]);

  /// Opens a nearby kiosk after the person confirmed its name.
  Future<void> openNearby(NearbyKiosk choice) async {
    if (busy || !_available || page != Page.nearby) return;
    await _action(() async {
      final stamp = _generation;
      final name = choice.name, device = choice.device;
      _stopNearby();
      final kiosk = device == null
          ? await api.inspect(choice.address!, name)
          : await _openLink(device, name);
      final known = saved[kiosk.id];
      final status = (await _again(
        () => api.request(kiosk, 'auth/status', cookie: known?.cookie),
      )).json;
      _still(stamp);
      final setup = status['setupRequired'] == true;
      if (setup && status['nearbySetup'] != true) {
        throw const ApiException(
          409,
          'This kiosk needs its code now. If it has a screen, scan the code on it. If not, turn the kiosk off and on, and try again within 15 minutes.',
        );
      }
      if (!setup && known == null) {
        // A password goes only to a kiosk whose certificate this phone knows.
        throw const ApiException(
          403,
          'This kiosk already has an administrator, and this phone has not used it before. Connect the kiosk with an Ethernet cable, or connect a screen and scan its code.',
        );
      }
      _scanned = PairingLocator(kiosk.id, const []);
      _claiming = setup;
      if (setup && _link != null) {
        return _showNetwork(kiosk, await _readNetwork(kiosk));
      }
      if (status['authenticated'] == true) {
        return _showNetwork(kiosk, await _readNetwork(kiosk));
      }
      // The kiosk's own Wi-Fi ends when it joins another one, and a kiosk
      // accepts a new administrator only nearby. There the account comes first.
      _networkAfterLogin = true;
      selected = kiosk;
      role = 'admin';
      setupRequired = setup;
      page = Page.login;
    });
    if (page == Page.nearby) await _closeLink();
  }

  Future<void> refreshNetwork() async {
    if (page != Page.network || networkStep != NetworkStep.choose) return;
    await _action(() async => network = await _readNetwork(selected!));
  }

  Future<void> joinNetwork(String ssid, String password) async {
    if (page != Page.network || networkStep != NetworkStep.choose) return;
    await _action(() async {
      final kiosk = selected!;
      // The kiosk closes its setup Wi-Fi now and then to look for the networks
      // it knows. Then the password must wait.
      if (_link == null) await _readNetwork(kiosk);
      joining = ssid;
      Json answer;
      try {
        answer = (await _networkRequest(kiosk, 'network/join', {
          'ssid': ssid,
          'password': password,
        })).json;
      } on ApiException {
        rethrow;
      } on _Superseded {
        rethrow;
      } catch (_) {
        if (_link == null) {
          // The setup Wi-Fi can close before its answer arrives.
          answer = const {'accepted': true};
        } else {
          // The kiosk may have joined before Bluetooth dropped. Ask, and never
          // send the password again without the person.
          final state = await _readNetwork(kiosk);
          if (!state.online) {
            network = state;
            throw ApiException(502, state.error ?? bluetoothLost);
          }
          network = state;
          answer = const {};
        }
      }
      if (answer['accepted'] == true) {
        networkStep = NetworkStep.handover;
        _handover = Stopwatch()..start();
        return;
      }
      if (answer.isNotEmpty) network = KioskNetwork(answer);
      if (!network!.online) {
        throw ApiException(
          502,
          network!.error ?? 'The kiosk could not join this network. Check the name and password.',
        );
      }
      networkStep = NetworkStep.joined;
      if (!_claiming) await _preferNetwork();
    });
    if (page == Page.network && networkStep == NetworkStep.handover) {
      await scan();
    }
  }

  /// Called when a kiosk answers again after its setup Wi-Fi closed.
  Future<void> _afterHandover(Kiosk kiosk) async {
    await _action(() async {
      final stamp = _generation;
      final KioskNetwork state;
      try {
        final status = await api.request(kiosk, 'auth/status');
        _still(stamp);
        state = status.json['networkSetup'] == true
            ? await _readNetwork(kiosk)
            : KioskNetwork({'online': true, 'ssid': joining});
      } on ApiException catch (error) {
        if (error.status != 401) return;
        rethrow;
      } catch (_) {
        // It is between two networks. The search goes on.
        return;
      }
      if (state.online) {
        _showNetwork(kiosk, state);
        networkStep = NetworkStep.joined;
      } else if (state.error != null || _handover.elapsed.inSeconds > 90) {
        _showNetwork(kiosk, state);
        throw ApiException(
          502,
          state.error ?? 'The kiosk could not join this network. Check the name and password.',
        );
      }
      // Otherwise it is still trying, and its own Wi-Fi is about to close.
    });
    if (_searching && !_disposed) {
      _rescan?.cancel();
      _rescan = Timer(const Duration(seconds: 4), () => unawaited(scan()));
    }
  }

  /// Leaves the network page and returns the code to continue with.
  Future<PairingLocator?> finishNetwork() async {
    if (busy || page != Page.network || network?.online != true) return null;
    PairingLocator? next;
    await _action(() async {
      if (_link != null && network!.addresses.isEmpty) {
        network = await _readNetwork(selected!);
        if (network!.addresses.isEmpty) {
          throw const ApiException(
            502,
            'The kiosk has no address on its network yet. Try again in a moment.',
          );
        }
      }
      // Without a code, only a nearby phone may create the administrator.
      if (!_claiming) await _preferNetwork();
      next = _nextLocator(selected!);
    });
    return next;
  }

  /// Whether the open kiosk lets this nearby phone create its administrator.
  bool get claiming => _claiming;

  /// Whether signing in leads to the network page. Such a kiosk has no internet.
  bool get networkAfterLogin => _networkAfterLogin;

  PairingLocator _nextLocator(Kiosk kiosk) => PairingLocator(kiosk.id, [
    kiosk.address,
  ], setupToken: _scanned?.setupToken);

  void _showNetwork(Kiosk kiosk, KioskNetwork state) {
    _scanGeneration++;
    _rescan?.cancel();
    _scanTimeout?.cancel();
    _queue.clear();
    scanning = false;
    unawaited(device.stopDiscovery().catchError((_) {}));
    selected = kiosk;
    network = state;
    networkStep = NetworkStep.choose;
    page = Page.network;
  }

  Future<ApiResult> _networkRequest(
    Kiosk kiosk,
    String path, [
    Json? body,
  ]) async {
    final stamp = _generation;
    try {
      final result = await api.request(
        kiosk,
        path,
        body: body,
        cookie: saved[kiosk.id]?.cookie,
        networkToken: _networkToken,
      );
      _still(stamp);
      return result;
    } on ApiException catch (error) {
      if (error.status != 401) rethrow;
      if (_claiming) throw const ApiException(401, _windowOver);
      if (_networkToken == null) rethrow;
      throw const ApiException(
        401,
        'This code is too old. Go back and scan the newest code on the kiosk screen.',
      );
    }
  }

  Future<KioskNetwork> _readNetwork(Kiosk kiosk) async => KioskNetwork(
    (await _again(() => _networkRequest(kiosk, 'network'))).json,
  );

  /// Reads once more when Bluetooth drops. The computer of the kiosk can make a
  /// phone ask to pair, and refusing that may end the first connection.
  Future<T> _again<T>(Future<T> Function() read) async {
    final stamp = _generation;
    try {
      return await read();
    } on IOException {
      if (_link == null) rethrow;
      _still(stamp);
      return read();
    }
  }

  /// What to say when a request got no answer.
  String get _interrupted {
    if (_link != null) return bluetoothLost;
    final onSetupWifi =
        _networkAfterLogin ||
        page == Page.network && networkStep == NetworkStep.choose;
    return onSetupWifi
        ? 'The setup Wi-Fi of the kiosk closed for a moment. Join it again on this phone, then try again.'
        : 'Connection interrupted. Check the timer before retrying.';
  }

  void _still(int stamp) {
    if (stamp != _generation || _disposed) throw const _Superseded();
  }

  /// The first of [addresses] where the kiosk with this certificate answers.
  Future<Kiosk?> _reach(String id, Iterable<Uri> addresses) {
    final found = Completer<Kiosk?>();
    unawaited(
      Future.wait([
        for (final address in addresses)
          () async {
            try {
              final kiosk = await api.inspect(address, bluetoothName(id));
              if (kiosk.id == id && !found.isCompleted) found.complete(kiosk);
            } catch (_) {
              // Another address may answer.
            }
          }(),
      ]).then((_) {
        if (!found.isCompleted) found.complete(null);
      }),
    );
    return found.future;
  }

  /// Bluetooth is slow, and the kiosk may stop offering it once it has a
  /// network. It stays open only while this phone cannot reach that network.
  Future<void> _preferNetwork() async {
    final kiosk = selected;
    if (_link == null || kiosk == null) return;
    final stamp = _generation;
    final reached = await _reach(kiosk.id, network?.addresses ?? const []);
    _still(stamp);
    if (reached == null) return;
    selected = Kiosk(
      name: kiosk.name,
      address: reached.address,
      der: reached.der,
    );
    if (saved[kiosk.id] case final entry?) {
      saved[kiosk.id] = entry.at(reached.address);
      await _save();
      _still(stamp);
    }
    await _closeLink();
  }

  /// The address to remember. The Bluetooth one exists only on this phone.
  Uri _lasting(Kiosk kiosk) {
    if (kiosk.address != _link?.address) return kiosk.address;
    final address = network?.addresses.firstOrNull ?? saved[kiosk.id]?.address;
    if (address == null) {
      throw const ApiException(502, 'Kiosk returned an invalid response.');
    }
    return address;
  }

  Future<Kiosk> _findBluetooth(String id) async {
    final name = bluetoothName(id);
    final found = Completer<String>();
    final events = bluetooth.events.listen((event) {
      if (event['name'] == name && !found.isCompleted) {
        found.complete(event['found'] as String);
      }
    });
    final String device;
    try {
      await bluetooth.startScan();
      device = await found.future.timeout(
        const Duration(seconds: 15),
        onTimeout: () => throw const ApiException(
          404,
          'The kiosk was not found over Bluetooth. Stand next to it, scan the newest code on its screen and try again.',
        ),
      );
    } finally {
      unawaited(events.cancel());
      await bluetooth.stopScan().catchError((_) {});
    }
    final kiosk = await _openLink(device, name);
    if (kiosk.id == id) return kiosk;
    await _closeLink();
    throw const ApiException(
      400,
      'Could not verify the kiosk identity from this QR code.',
    );
  }

  Future<Kiosk> _openLink(String device, String name) async {
    final stamp = _generation;
    await _closeLink();
    final link = await bluetooth.open(device);
    if (stamp != _generation || _disposed) {
      await link.close();
      throw const _Superseded();
    }
    _link = link;
    final kiosk = await _again(() => api.inspect(link.address, name));
    _still(stamp);
    return kiosk;
  }

  /// Ends a setup that led nowhere, so that the kiosk is free for others.
  void leaveSetup() {
    if (page == Page.kiosks) _endNetworkSetup();
  }

  Future<void> _closeLink() async {
    final link = _link;
    _link = null;
    await link?.close();
  }

  void _stopNearby() {
    if (_nearbyEvents == null) return;
    unawaited(_nearbyEvents!.cancel());
    _nearbyEvents = null;
    unawaited(bluetooth.stopScan().catchError((_) {}));
  }

  /// Forgets everything about the kiosk that was being set up.
  void _endNetworkSetup() {
    _stopNearby();
    unawaited(_closeLink());
    nearby = [];
    network = null;
    networkStep = NetworkStep.choose;
    joining = null;
    _networkToken = null;
    _scanned = null;
    _claiming = false;
    _networkAfterLogin = false;
  }
}

const _windowOver =
    'The time to set up this kiosk without a code is over. Turn the kiosk off and on, then start again.';

/// Where NetworkManager puts a computer that shares its own Wi-Fi.
final _hotspotAddress = Uri.parse('https://10.42.0.1:8443');
