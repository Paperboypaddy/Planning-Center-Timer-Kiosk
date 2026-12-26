import 'dart:async';
import 'dart:collection';
import 'dart:io' show IOException;

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'bluetooth.dart';
import 'models.dart';
import 'operator.dart';
import 'pco_account.dart';
import 'pco_sign_in.dart';
import 'production.dart';
import 'platform.dart';

part 'network_setup.dart';

enum Page { welcome, kiosks, nearby, network, login, timer }

class PairPrompt {
  PairPrompt(this.kiosk, this.id, this.symbols, this.ttl)
    : elapsed = Stopwatch()..start();
  final Kiosk kiosk;
  final String id, symbols;
  final int ttl;
  final Stopwatch elapsed;
  int get seconds =>
      ((ttl - elapsed.elapsedMilliseconds) / 1000).ceil().clamp(0, 30);
}

class TimerController extends ChangeNotifier {
  TimerController(
    this.api,
    this.device, {
    OperatorSettings? operatorSettings,
    PcoSignIn? pcoSignIn,
    PcoAccount? pcoAccount,
    BluetoothPlatform? bluetooth,
    this.demoMode = false,
    this.rehearsalMode = false,
  }) : operatorSettings = operatorSettings ?? OperatorSettings(),
       pcoAccount = pcoAccount ?? PcoAccount(),
       bluetooth = bluetooth ?? BluetoothPlatform() {
    this.pcoSignIn =
        pcoSignIn ?? PcoSignIn(language: () => this.operatorSettings.language);
    this.operatorSettings.addListener(_operatorChanged);
  }
  final OperatorSettings operatorSettings;
  late final PcoSignIn pcoSignIn;
  final PcoAccount pcoAccount;
  final BluetoothPlatform bluetooth;

  /// Kiosks next to this phone that offer setup, by name.
  List<NearbyKiosk> nearby = [];

  /// What the kiosk on the network page last said about its network.
  KioskNetwork? network;
  NetworkStep networkStep = NetworkStep.choose;
  String? joining;
  BluetoothLink? _link;
  StreamSubscription<Json>? _nearbyEvents;
  String? _networkToken;
  PairingLocator? _scanned;
  bool _claiming = false, _networkAfterLogin = false, _resumeLink = false;
  Stopwatch _handover = Stopwatch();

  /// The Planning Center person who uses this app, or null for local only.
  PcoPerson? person;

  /// Whether the open kiosk accepts Planning Center accounts from its church.
  bool kioskPlanningCenter = false;
  bool supportsPcoSignIn = false, pcoConnected = false, demoKiosk = false;
  final bool demoMode;
  final bool rehearsalMode;
  bool Function()? controlsRestricted;
  String role = 'admin';
  bool supportsProduction = false;
  bool get canOperate => role != 'viewer';
  bool get canAdminister => role == 'admin';
  bool get canUseOperatorControls =>
      canOperate &&
      !_restricted &&
      !busy &&
      !reconnecting &&
      _available &&
      page == Page.timer;
  bool get canSendProductionCommand =>
      canUseOperatorControls && timer?.needsControl != true;
  final Map<String, KioskOverview> overviews = {};
  Json? _lastSurface;
  DateTime? _lastSurfaceAt;
  Future<void> _surfaceWrite = Future.value();
  bool _liveWasEnabled = false, _watchWasEnabled = false;
  DateTime? lastSynchronized;
  Duration? roundTripTime;
  int _failedPolls = 0;
  bool? _discoveryAvailable;
  bool _initialized = false;
  bool _widgetWasEnabled = false;
  bool _wasLocked = false;
  bool _operatorActive = false;
  bool _needsRevalidation = false;
  int? _lastFeedbackBand;
  String? _lastFeedbackItem;
  bool get reconnecting =>
      _needsRevalidation || _reconnectId != null || _failedPolls > 0;
  ConnectionQuality get connectionQuality {
    if (reconnecting) {
      return _failedPolls >= 3 || page == Page.kiosks
          ? ConnectionQuality.offline
          : ConnectionQuality.reconnecting;
    }
    final latency = roundTripTime;
    if (latency == null) return ConnectionQuality.unknown;
    if (latency.inMilliseconds <= 150) return ConnectionQuality.excellent;
    if (latency.inMilliseconds <= 500) return ConnectionQuality.good;
    return ConnectionQuality.poor;
  }

  Map<String, Object?> get diagnostics => {
    'quality': connectionQuality.name,
    'lastSynchronized': lastSynchronized?.toIso8601String(),
    'latencyMs': roundTripTime?.inMilliseconds,
    'failedPolls': _failedPolls,
    'pairedKiosks': saved.length,
    'visibleKiosks': online.length,
    'scanning': scanning,
    'reconnecting': reconnecting,
    'demo': demoMode,
    'discoveryAvailable': _discoveryAvailable,
    'widgetError': operatorSettings.widgetError,
    'settingsError': operatorSettings.settingsError,
  };

  bool get _restricted =>
      operatorSettings.controlsLocked ||
      operatorSettings.observerMode ||
      operatorSettings.locked ||
      !canOperate ||
      controlsRestricted?.call() == true;
  bool get _available => !operatorSettings.locked && _active && !_disposed;

  void _operatorChanged() {
    if (_disposed) return;
    final locked = operatorSettings.locked;
    if (locked && !_wasLocked) {
      _poll?.cancel();
      _rescan?.cancel();
      _scanTimeout?.cancel();
      unawaited(device.stopDiscovery().catchError((_) {}));
    } else if (!locked &&
        _wasLocked &&
        _initialized &&
        _operatorActive &&
        _active) {
      unawaited(lifecycle(true));
    }
    _wasLocked = locked;
    if (operatorSettings.widgetEnabled != _widgetWasEnabled) {
      _widgetWasEnabled = operatorSettings.widgetEnabled;
      _publishWidget();
    }
    _publishSurfaces();
    notifyListeners();
  }

  void _publishWidget({bool clear = false, bool? connected}) {
    if (demoMode || !_operatorActive) return;
    unawaited(
      operatorSettings.publishWidget(
        clear ? null : timer,
        connected:
            connected ?? (_failedPolls == 0 && page == Page.timer && _active),
        kioskName: selected?.name,
        synchronizedAt: lastSynchronized,
      ),
    );
  }

  void _publishSurfaces({bool clear = false}) {
    if (demoMode) return;
    final settings = operatorSettings;
    final live = settings.liveActivityEnabled,
        watch = settings.companionEnabled;
    if (!live && !watch && !_liveWasEnabled && !_watchWasEnabled) return;
    final oldLive = _liveWasEnabled, oldWatch = _watchWasEnabled;
    _liveWasEnabled = live;
    _watchWasEnabled = watch;
    final now = DateTime.now();
    final current = timer, kiosk = selected;
    final payload =
        clear ||
            settings.locked ||
            current == null ||
            current.items.isEmpty ||
            kiosk == null
        ? null
        : displaySnapshot(
            current,
            identity: kiosk.id,
            kioskName: settings.kioskName(kiosk.id, kiosk.name),
            controlsEnabled: canSendProductionCommand && !current.held,
            now: now,
            synchronizedAt: lastSynchronized,
          );
    final last = _lastSurface;
    if (payload != null &&
        last != null &&
        _lastSurfaceAt != null &&
        live == oldLive &&
        watch == oldWatch &&
        now.difference(_lastSurfaceAt!) < const Duration(seconds: 5) &&
        [
          'identity',
          'revision',
          'index',
          'running',
          'held',
          'controlsEnabled',
        ].every((key) => payload[key] == last[key])) {
      return;
    }
    if (payload == null &&
        last == null &&
        live == oldLive &&
        watch == oldWatch &&
        _lastSurfaceAt != null) {
      return;
    }
    _lastSurface = payload;
    _lastSurfaceAt = now;
    _surfaceWrite = _surfaceWrite.then((_) async {
      try {
        if (live || oldLive) {
          await settings.productionPlatform.updateLiveActivity(
            live ? payload : null,
          );
        }
      } catch (_) {}
      try {
        if (watch || oldWatch) {
          await settings.productionPlatform.updateCompanion(
            watch ? payload : null,
          );
        }
      } catch (_) {}
    });
  }

  Future<Json> companionCommand(Json data) async {
    final current = timer;
    if (demoMode ||
        !operatorSettings.companionEnabled ||
        !canSendProductionCommand ||
        current == null ||
        current.held ||
        selected?.id != data['identity'] ||
        current.revision != data['revision'] ||
        current.index != data['index']) {
      return {
        'ok': false,
        'message': 'Open Service Timer on your phone and refresh.',
      };
    }
    switch (data['action']) {
      case 'start':
        if (current.running) return {'ok': false};
        await command('start');
      case 'pause':
        if (!current.running) return {'ok': false};
        await command('pause');
      case 'next':
        if (current.index + 1 >= current.items.length) return {'ok': false};
        await command('jump', {'index': current.index + 1});
      case 'previous':
        if (current.index <= 0) return {'ok': false};
        await command('jump', {'index': current.index - 1});
      default:
        return {'ok': false};
    }
    return {
      'ok': message == null,
      if (message != null)
        'message': 'Timer action was not confirmed. Refresh on the phone.',
    };
  }

  void _acceptTimer(Json data, {Duration? latency}) {
    final current = TimerSnapshot(data);
    timer = current;
    supportsProduction = supportsProduction || current.supportsProduction;
    role = current.role ?? role;
    lastSynchronized = DateTime.now();
    if (latency != null) roundTripTime = latency;
    _failedPolls = 0;
    _needsRevalidation = false;
    _reconnectId = null;
    final remaining = current.remaining();
    final band = remaining < 0
        ? 2
        : current.warning > 0 && remaining <= current.warning * 1000
        ? 1
        : 0;
    final item =
        '${selected?.id}:${current.name}:${current.index}:${current.title}';
    if (_lastFeedbackItem == item &&
        current.running &&
        band > (_lastFeedbackBand ?? 0)) {
      unawaited(
        operatorSettings.feedback(
          band == 2 ? OperatorFeedback.overtime : OperatorFeedback.warning,
        ),
      );
    }
    _lastFeedbackItem = item;
    _lastFeedbackBand = band;
    _publishWidget();
    _publishSurfaces();
  }

  final KioskApi api;
  final DevicePlatform device;
  final Map<String, Kiosk> online = {};
  final Map<String, SavedKiosk> saved = {};
  final Queue<(Uri, String, bool)> _queue = Queue();
  final Set<Uri> _seen = {};
  final Map<Uri, String> _manualAddresses = {};
  final Map<String, List<Kiosk>> _candidates = {};
  static const _candidateLimit = 64;
  StreamSubscription<Json>? _discovery;
  Timer? _rescan, _poll, _scanTimeout;
  int _generation = 0, _scanGeneration = 0, _probes = 0;
  bool _active = true, _disposed = false, _polling = false;
  String? _reconnectId;
  Future<void> _storage = Future.value();
  Page page = Page.kiosks;
  Kiosk? selected;
  String? _setupToken;
  TimerSnapshot? timer;
  bool busy = false, setupRequired = false, scanning = false;
  String? message, storageWarning;
  bool _storageReadFailed = false;
  bool get needsStorageRecovery => _storageReadFailed;
  List<Json> services = [];

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  void _notice(String? text) {
    message = text;
    notifyListeners();
  }

  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;
    _operatorActive = true;
    await operatorSettings.initialize();
    if (_disposed) return;
    try {
      for (final kiosk in await device.load()) {
        saved[kiosk.id] = kiosk;
      }
    } on StorageReadException catch (error) {
      for (final kiosk in error.recovered) {
        saved[kiosk.id] = kiosk;
      }
      _storageReadFailed = true;
      storageWarning = 'Some saved kiosks could not be read. Changes will be kept only for this session.';
    } catch (_) {
      _storageReadFailed = true;
      storageWarning = 'Secure storage could not be opened. Changes will be kept only for this session. Restart the app to retry.';
    }
    if (_disposed) return;
    Json? account;
    try {
      account = demoMode ? const {} : await device.loadAccount();
    } catch (_) {
      // Unreadable counts as not chosen yet.
    }
    if (_disposed) return;
    person = PcoPerson.fromJson(account);
    // Someone who already has kiosks keeps working with kiosk accounts and can
    // choose in the app preferences.
    if (account == null && saved.isEmpty && !_storageReadFailed) {
      page = Page.welcome;
    }
    _discovery = device.discoveries.listen(
      (event) {
        if (event['error'] != null) {
          _discoveryAvailable = false;
          _notice(
            'Local discovery is unavailable. You can enter an address manually.',
          );
        } else if (_searching && _available) {
          _discoveryAvailable = true;
          try {
            _enqueue(
              kioskAddress(event['address'] as String),
              event['name'] as String,
            );
          } catch (_) {}
        }
      },
      onError: (_) =>
          _notice('Local discovery is unavailable. Enter an address manually.'),
    );
    if (!operatorSettings.locked) {
      if (demoMode && saved.isNotEmpty) {
        final entry = saved.values.first;
        final kiosk = await api.inspect(entry.address, entry.name);
        online[kiosk.id] = kiosk;
        await select(kiosk);
      } else if (page == Page.welcome) {
        notifyListeners();
      } else {
        await findKiosks();
      }
    }
  }

  Future<void> _saveAccount() async {
    try {
      await device.saveAccount(person?.toJson() ?? const {});
    } catch (_) {
      storageWarning = 'Secure storage could not save changes. Sign-in and pairing are available for this session only until storage recovers.';
    }
  }

  /// Signs the person in to this app. Kiosks still check for themselves.
  Future<void> signInToApp() async {
    if (demoMode) return;
    var completed = false;
    await _action(() async {
      final stamp = _generation;
      final result = await pcoAccount.signIn(pcoSignIn);
      await _unlocked();
      if (stamp != _generation || _disposed) return;
      person = result;
      await _saveAccount();
      completed = true;
    });
    if (_disposed) return;
    if (completed && page == Page.welcome) {
      await findKiosks();
    } else if (page == Page.kiosks) {
      // The search stopped while the browser was in front.
      await scan();
    }
  }

  /// Uses kiosk accounts only. Signing out also ends what the Planning Center
  /// account opened on this phone.
  Future<void> continueLocal() async {
    if (demoMode || busy || _disposed) return;
    final open = saved[selected?.id]?.planningCenter == true;
    person = null;
    saved.updateAll(
      (_, kiosk) => kiosk.planningCenter ? kiosk.withCookie(null) : kiosk,
    );
    notifyListeners();
    await _saveAccount();
    await _save();
    if (_disposed) return;
    if (page == Page.welcome || open && page != Page.kiosks) {
      await findKiosks();
    } else {
      notifyListeners();
    }
  }

  Future<void> _save() {
    if (_storageReadFailed) return Future.value();
    final snapshot = saved.values.toList();
    final write = _storage.then((_) async {
      try {
        await device.save(snapshot);
        storageWarning = null;
      } catch (_) {
        storageWarning = 'Secure storage could not save changes. Sign-in and pairing are available for this session only until storage recovers.';
      }
      notifyListeners();
    });
    _storage = write;
    return write;
  }

  Future<void> recoverStorage() async {
    if (!_storageReadFailed || busy || _disposed) return;
    _generation++;
    _poll?.cancel();
    _polling = false;
    busy = true;
    notifyListeners();
    try {
      await device.recover(saved.values.toList());
      _storageReadFailed = false;
      storageWarning = null;
    } catch (_) {
      storageWarning = 'Secure storage recovery failed. The saved data remains protected. Try again after restarting.';
    } finally {
      busy = false;
      notifyListeners();
      _resumeAfterPairing();
    }
  }

  Future<void> lifecycle(bool active) async {
    _active = active;
    if (!active) {
      if (page == Page.timer) _needsRevalidation = true;
      _publishWidget(connected: false);
      _publishSurfaces();
      notifyListeners();
    }
    _operatorActive = active;

    if (!active) {
      _poll?.cancel();
      _rescan?.cancel();
      _scanTimeout?.cancel();
      // The question for permission also puts the app in the background.
      if (page == Page.nearby && !busy) _stopNearby();
      await device.stopDiscovery().catchError((_) {});
      await device.keepAwake(false).catchError((_) {});
      return;
    }
    if (_disposed || operatorSettings.locked) return;
    // A request may be on its way through the link. Then it waits for the end.
    _resumeLink = busy;
    if (!busy) await _link?.resume();
    if (_searching && !busy) {
      await scan();
    }
    if (page == Page.nearby && !busy) await findNearby();
    if (page == Page.timer) {
      await device.keepAwake(true).catchError((_) {});
      // The person may have joined the kiosk's network in the meantime.
      if (_link != null && !busy) await _action(_preferNetwork);
      _schedulePoll(Duration.zero);
    }
  }

  Future<void> findKiosks({
    String? reconnectId,
    bool keepMessage = false,
  }) async {
    _generation++;
    _reconnectId = reconnectId;
    if (reconnectId == null) {
      _needsRevalidation = false;
      _failedPolls = 0;
      roundTripTime = null;
      lastSynchronized = null;
      _lastFeedbackBand = null;
      _lastFeedbackItem = null;
      _publishWidget(clear: true);
      _publishSurfaces(clear: true);
    } else {
      _publishWidget(connected: false);
      _publishSurfaces();
    }
    _poll?.cancel();
    _rescan?.cancel();
    _scanTimeout?.cancel();
    unawaited(device.keepAwake(false).catchError((_) {}));
    page = Page.kiosks;
    selected = null;
    _endNetworkSetup();
    _setupToken = null;
    // Leaving on purpose ends the scan. A failed connection or a Wi-Fi
    // handover returns here too, and the same kiosk can still continue.
    timer = null;
    role = 'admin';
    supportsProduction = false;
    supportsPcoSignIn = false;
    pcoConnected = false;
    kioskPlanningCenter = false;
    demoKiosk = false;
    busy = false;
    _polling = false;
    if (!keepMessage) message = null;
    if (_available) {
      await scan();
    } else {
      notifyListeners();
    }
  }

  /// Whether kiosks on the network are being looked for: to choose one, or to
  /// meet the one that just changed networks.
  bool get _searching =>
      page == Page.kiosks ||
      page == Page.network && networkStep == NetworkStep.handover;

  Future<void> scan() async {
    if (!_available || !_searching || busy) return;
    final stamp = ++_scanGeneration;
    _queue.clear();
    _seen.clear();
    _candidates.clear();
    scanning = true;
    notifyListeners();
    await device.stopDiscovery().catchError((_) {});
    if (stamp != _scanGeneration || _disposed || !_searching) return;
    try {
      await device.startDiscovery();
      _discoveryAvailable = true;
    } catch (_) {
      _discoveryAvailable = false;
      _notice('Discovery is unavailable. Enter an address manually.');
    }
    for (final kiosk in saved.values) {
      _enqueue(kiosk.address, kiosk.name);
    }
    for (final entry in _manualAddresses.entries) {
      _enqueue(entry.key, entry.value);
    }
    final moving = page == Page.network ? selected : null;
    if (moving != null) _enqueue(moving.address, moving.name);
    _rescan?.cancel();
    final soon = _reconnectId != null || moving != null;
    _rescan = Timer(Duration(seconds: soon ? 4 : 30), () {
      if (_searching) unawaited(scan());
    });
    _scanTimeout?.cancel();
    _scanTimeout = Timer(const Duration(seconds: 6), () {
      if (stamp == _scanGeneration && _searching && !_disposed) {
        online.removeWhere((id, _) => !_candidates.containsKey(id));
        scanning = false;
        notifyListeners();
      }
    });
  }

  void manualAddress(String text) {
    if (!_available) return;
    try {
      final address = kioskAddress(text);
      if (_manualAddresses.length >= 16 &&
          !_manualAddresses.containsKey(address)) {
        _manualAddresses.remove(_manualAddresses.keys.first);
      }
      _manualAddresses[address] = address.host;
      _seen.remove(address);
      _notice(null);
      _enqueue(address, address.host, manual: true);
    } on FormatException catch (e) {
      _notice(e.message);
    }
  }

  void _enqueue(Uri address, String name, {bool manual = false}) {
    if (!manual &&
        (_queue.length >= _candidateLimit ||
            _seen.length >= _candidateLimit * 2)) {
      return;
    }
    if (_seen.add(address)) {
      final boundedName = String.fromCharCodes(name.runes.take(80));
      if (manual) {
        if (_queue.length >= _candidateLimit) _queue.removeLast();
        _queue.addFirst((address, boundedName, true));
      } else {
        _queue.add((address, boundedName, false));
      }
      _runProbes();
    }
  }

  void _runProbes() {
    while (_probes < 3 && _queue.isNotEmpty && _searching && _available) {
      final (address, name, manual) = _queue.removeFirst();
      final stamp = _scanGeneration;
      _probes++;
      unawaited(() async {
        try {
          final kiosk = await api.inspect(address, name);
          if (_disposed || stamp != _scanGeneration || !_searching) {
            return;
          }
          if (!_candidates.containsKey(kiosk.id) &&
              _candidates.length >= _candidateLimit &&
              !saved.containsKey(kiosk.id)) {
            return;
          }
          final candidates = _candidates.putIfAbsent(kiosk.id, () => []);
          if (!candidates.any((entry) => entry.address == kiosk.address) &&
              candidates.length < 4) {
            candidates.add(kiosk);
            candidates.sort((a, b) {
              final oldAddress = saved[kiosk.id]?.address;
              int rank(Kiosk entry) => entry.address == oldAddress
                  ? 0
                  : entry.address.host.contains(':')
                  ? 2
                  : 1;
              return rank(a).compareTo(rank(b));
            });
          }
          online[kiosk.id] = candidates.first;
          notifyListeners();
          if (_reconnectId == kiosk.id && !busy) {
            await select(online[kiosk.id]!, automatic: true);
          } else if (page == Page.network &&
              selected?.id == kiosk.id &&
              !busy) {
            await _afterHandover(kiosk);
          }
        } catch (_) {
          if (stamp == _scanGeneration && page == Page.kiosks && !_disposed) {
            _seen.remove(address);
            if (manual) {
              _notice(
                'Could not verify that kiosk. Check its HTTPS address, certificate validity and connection.',
              );
            }
          }
        } finally {
          _probes--;
          _runProbes();
        }
      }());
    }
  }

  Future<PairPrompt?> beginPair(Kiosk kiosk) async {
    if (busy || !_available) return null;
    _poll?.cancel();
    _polling = false;
    final stamp = ++_generation;
    final elapsed = Stopwatch()..start();
    busy = true;
    message = null;
    notifyListeners();
    try {
      final own = pairingCommitment();
      final result = await api.request(
        kiosk,
        'pairing/start',
        body: {'commit': own.commit},
      );
      if (stamp != _generation || _disposed) return null;
      final data = result.json;
      // Sent only now that the kiosk has committed to its own number.
      await api.request(
        kiosk,
        'pairing/reveal',
        body: {'id': data['id'], 'nonce': own.nonce},
      );
      if (stamp != _generation || _disposed) return null;
      return PairPrompt(
        kiosk,
        data['id'] as String,
        pairingSymbols(
          kiosk.der,
          pairingSeed(data['nonce'] as String, own.nonce),
        ),
        ((data['ttl'] as int) - elapsed.elapsedMilliseconds).clamp(0, 30000),
      );
    } catch (e) {
      if (stamp == _generation) {
        busy = false;
        _notice(
          _error(e, 'Could not start pairing. Check the kiosk and try again.'),
        );
        _resumeAfterPairing();
      }
      return null;
    }
  }

  Future<void> finishPair(
    PairPrompt prompt,
    bool confirmed, {
    bool identifyOnly = false,
    bool scanned = false,
  }) async {
    final stamp = _generation;
    try {
      await api.request(
        prompt.kiosk,
        'pairing/finish',
        body: {'id': prompt.id, 'confirm': confirmed},
      );
      if (stamp != _generation || _disposed) return;
      busy = false;
      if (confirmed && !identifyOnly) {
        final kiosk = prompt.kiosk;
        saved[kiosk.id] = SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: _lasting(kiosk),
          cookie: saved[kiosk.id]?.cookie,
          planningCenter: saved[kiosk.id]?.planningCenter ?? false,
        );
        await _save();
        // A kiosk just added from a code never opens the browser by itself.
        if (stamp == _generation) await select(kiosk, automatic: scanned);
      } else {
        _notice(confirmed ? 'TV verified.' : null);
      }
    } catch (e) {
      if (stamp == _generation) {
        busy = false;
        _notice(
          confirmed ? _error(e, 'Could not confirm pairing. Try again.') : null,
        );
      }
    } finally {
      if (stamp == _generation) {
        busy = false;
        notifyListeners();
        _resumeAfterPairing();
      }
    }
  }

  void _resumeAfterPairing() {
    _schedulePoll();
    if (_active && page == Page.kiosks && (_rescan?.isActive != true)) {
      _rescan = Timer(const Duration(seconds: 30), () => unawaited(scan()));
    }
  }

  Future<void> forget(String id) async {
    saved.remove(id);
    overviews.remove(id);
    try {
      await _save();
      _notice(null);
    } catch (_) {
      _notice('Could not update secure storage.');
    }
  }

  /// [automatic] means nobody asked for this kiosk to be signed in to, so the
  /// browser must stay closed.
  Future<void> select(Kiosk kiosk, {bool automatic = false}) async {
    if (busy || !_available || !saved.containsKey(kiosk.id)) return;
    final entry = saved[kiosk.id]!;
    final candidates = <Uri, Kiosk>{
      kiosk.address: kiosk,
      if (entry.address != kiosk.address)
        entry.address: Kiosk(
          name: entry.name,
          address: entry.address,
          der: kiosk.der,
        ),
      for (final other in _candidates[kiosk.id] ?? <Kiosk>[])
        other.address: other,
    };
    _generation++;
    _scanGeneration++;
    _rescan?.cancel();
    _scanTimeout?.cancel();
    _queue.clear();
    selected = kiosk;
    _setupToken = null;
    role = 'admin';
    supportsProduction = false;
    supportsPcoSignIn = false;
    pcoConnected = false;
    kioskPlanningCenter = false;
    demoKiosk = false;
    page = Page.login;
    setupRequired = false;
    timer = null;
    unawaited(device.stopDiscovery().catchError((_) {}));
    var verified = false, needsAccount = false;
    await _action(() async {
      Object? failure;
      Json? state;
      for (final candidate in candidates.values.take(4)) {
        selected = candidate;
        try {
          state = await _request('auth/status');
          if (state['authenticated'] is! bool ||
              state['setupRequired'] is! bool) {
            throw const ApiException(
              502,
              'Invalid kiosk authentication response.',
            );
          }
          break;
        } catch (error) {
          if (error is _Superseded) rethrow;
          failure = error;
          state = null;
        }
      }
      if (state == null) {
        throw failure ?? const ApiException(502, 'Kiosk unavailable.');
      }
      if (state['setupRequired'] == true &&
          state['setupTokenRequired'] == true) {
        _reconnectId = null;
        message =
            'Scan the QR on the kiosk screen to create the administrator.';
        return;
      }
      final chosen = selected!;
      verified = true;
      saved[kiosk.id] = SavedKiosk(
        id: kiosk.id,
        name: entry.name,
        address: _lasting(chosen),
        cookie: saved[kiosk.id]?.cookie,
        planningCenter: saved[kiosk.id]?.planningCenter ?? false,
      );
      await _save();
      kioskPlanningCenter = state['planningCenter'] == true;
      if (state['authenticated'] == true) {
        if (state['account'] is Map) {
          role = state['account']['role'] as String? ?? 'admin';
        }
        await _openTimer();
      } else {
        setupRequired = state['setupRequired'] == true;
        needsAccount = !setupRequired;
        _reconnectId = null;
        _failedPolls = 0;
        _needsRevalidation = false;
      }
    });
    if ((!verified ||
            (_reconnectId != null && saved[kiosk.id]?.cookie != null)) &&
        !_disposed &&
        page == Page.login) {
      await findKiosks(reconnectId: _reconnectId, keepMessage: true);
    } else if (needsAccount &&
        !automatic &&
        !_disposed &&
        page == Page.login &&
        selected?.id == kiosk.id) {
      await signInToKiosk();
    }
  }

  bool get canUsePlanningCenterAccount =>
      person != null && kioskPlanningCenter && !setupRequired && !demoMode;

  /// Signs in to the open kiosk with a Planning Center account. The kiosk makes
  /// the address and trades the code; the phone only checks both.
  Future<void> signInToKiosk() async {
    if (!canUsePlanningCenterAccount || page != Page.login) return;
    await _action(() async {
      final stamp = _generation;
      final Json start;
      try {
        start = await _request('auth/planning-center/start', body: {});
      } on ApiException catch (error) {
        if (error.code != 'not_connected') rethrow;
        // The sign-in screen explains why it asks for a kiosk account.
        kioskPlanningCenter = false;
        return;
      }
      final url = start['url'], binding = start['binding'];
      if (url is! String || binding is! String) {
        throw const ApiException(
          502,
          'The kiosk did not provide a sign-in URL.',
        );
      }
      final callback = await pcoSignIn.authorize(
        url,
        scope: pcoIdentityScope,
        proof: (binding: binding, kioskId: selected!.id),
      );
      await _unlocked();
      if (stamp != _generation || _disposed) return;
      final result = await _request(
        'auth/planning-center/finish',
        body: callback,
      );
      if (result['account'] case {'role': final String granted}) {
        role = granted;
      } else {
        throw const ApiException(502, 'Invalid kiosk authentication response.');
      }
      await _openTimer();
    });
  }

  Future<void> login(String username, String password) => _action(() async {
    final token = _setupToken;
    final kiosk = selected;
    final Json response;
    if (setupRequired && kiosk != null && (token != null || _claiming)) {
      final stamp = _generation;
      final ApiResult result;
      try {
        result = await api.request(
          kiosk,
          'auth/setup',
          body: {
            'username': username.trim(),
            'password': password,
            'setupToken': ?token,
          },
        );
      } on ApiException catch (error) {
        if (!_claiming || error.status != 403) rethrow;
        throw const ApiException(403, _windowOver);
      }
      if (stamp != _generation || _disposed) throw const _Superseded();
      if (result.json['authenticated'] != true || result.cookie == null) {
        throw const ApiException(
          502,
          'Invalid kiosk setup response. Scan the TV again.',
        );
      }
      saved[kiosk.id] = SavedKiosk(
        id: kiosk.id,
        name: kiosk.name,
        address: _lasting(kiosk),
        cookie: result.cookie,
      );
      _setupToken = null;
      _claiming = false;
      setupRequired = false;
      await _save();
      if (stamp != _generation || _disposed) throw const _Superseded();
      response = result.json;
    } else {
      response = await _request(
        setupRequired ? 'auth/setup' : 'auth/login',
        body: {'username': username.trim(), 'password': password},
      );
    }
    if (response['account'] is Map) {
      role = response['account']['role'] as String? ?? 'admin';
    }
    if (_networkAfterLogin && selected != null) {
      final state = await _readNetwork(selected!);
      _networkAfterLogin = false;
      return _showNetwork(selected!, state);
    }
    await _openTimer();
  });

  Future<void> _openTimer() async {
    await _preferNetwork();
    final response = await _request('state');
    services = jsonList(response['services']);
    supportsProduction =
        response['capabilities'] is Map &&
        response['capabilities']['productionSuite'] == 1;
    supportsPcoSignIn =
        canAdminister &&
        response['capabilities'] is Map &&
        response['capabilities']['pcoOAuth'] == 1;
    demoKiosk =
        response['capabilities'] is Map &&
        response['capabilities']['demoHost'] == 1;
    pcoConnected =
        demoKiosk ||
        supportsPcoSignIn &&
            (await _request('pco/status'))['connected'] == true;
    final elapsed = Stopwatch()..start();
    final data = await _request('timer');
    page = Page.timer;
    _acceptTimer(data, latency: elapsed.elapsed);
    unawaited(device.keepAwake(_active).catchError((_) {}));
  }

  Future<Json> _request(String path, {Json? body}) async {
    final kiosk = selected;
    if (kiosk == null || !saved.containsKey(kiosk.id)) {
      throw const ApiException(400, 'Choose a paired kiosk.');
    }
    final stamp = _generation;
    try {
      final result = await api.request(
        kiosk,
        path,
        body: body,
        cookie: saved[kiosk.id]?.cookie,
      );
      if (stamp != _generation || _disposed) throw const _Superseded();
      if (result.cookie != null || path == 'auth/logout') {
        saved[kiosk.id] = saved[kiosk.id]!.withCookie(
          path == 'auth/logout' ? null : result.cookie,
          planningCenter: path == 'auth/planning-center/finish',
        );
        await _save();
      }
      return result.json;
    } on ApiException catch (e) {
      if (stamp == _generation && e.code == 'control_required') {
        _needsRevalidation = true;
      }
      if (stamp == _generation &&
          supportsPcoSignIn &&
          e.code == 'unauthorized') {
        pcoConnected = false;
        notifyListeners();
      }
      if (stamp == _generation && e.status == 401 && e.code != 'unauthorized') {
        saved[kiosk.id] = saved[kiosk.id]!.withCookie(null);
        await _save();
        if (stamp == _generation) {
          page = Page.login;
          timer = null;
          _needsRevalidation = false;
          _failedPolls = 0;
          _reconnectId = null;
          _publishWidget(clear: true);
          _publishSurfaces(clear: true);
          setupRequired = false;
          unawaited(device.keepAwake(false).catchError((_) {}));
          notifyListeners();
        }
      }
      rethrow;
    }
  }

  Future<void> _action(Future<void> Function() action) async {
    if (busy || !_available) return;
    final stamp = ++_generation;
    _poll?.cancel();
    _polling = false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      await action();
    } catch (error) {
      if (stamp == _generation) {
        message = _error(error, _interrupted);
      }
    } finally {
      if (stamp == _generation) {
        busy = false;
        if (_resumeLink) unawaited(_link?.resume());
        _resumeLink = false;
        _publishSurfaces();
        notifyListeners();
        // The sign-in browser puts the app in the background. Confirm the
        // timer right away so the controls return without a pause.
        _schedulePoll(_needsRevalidation ? Duration.zero : null);
      }
    }
  }

  Duration get nextPollDelay {
    if (_failedPolls > 0) {
      return Duration(seconds: [1, 2, 4, 8, 15][_failedPolls.clamp(1, 5) - 1]);
    }
    if (_link != null) return const Duration(seconds: 4);
    if (timer?.running == true) return const Duration(milliseconds: 800);
    return timer?.items.isNotEmpty == true
        ? const Duration(seconds: 2)
        : const Duration(seconds: 4);
  }

  void _schedulePoll([Duration? delay]) {
    _poll?.cancel();
    if (_available && page == Page.timer && !busy) {
      _poll = Timer(delay ?? nextPollDelay, _pollOnce);
    }
  }

  Future<void> retryConnection() async {
    if (busy || !_available) return;
    if (page == Page.kiosks) {
      await scan();
      return;
    }
    if (page == Page.timer) {
      _poll?.cancel();
      await _pollOnce();
    }
  }

  Future<void> _pollOnce() async {
    if (_polling || busy || !_available || page != Page.timer) return;
    final stamp = _generation;
    final elapsed = Stopwatch()..start();
    _polling = true;
    try {
      final data = await _request('timer');
      if (stamp == _generation) {
        final wasReconnecting = _failedPolls > 0;
        _acceptTimer(data, latency: elapsed.elapsed);
        if (wasReconnecting) message = null;
        notifyListeners();
      }
    } on ApiException catch (e) {
      if (stamp == _generation && page == Page.timer) {
        _failedPolls++;
        _publishWidget(connected: false);
        _publishSurfaces();
        if (_failedPolls >= 3) {
          await findKiosks(reconnectId: selected?.id, keepMessage: true);
        } else {
          _notice(e.message);
        }
      }
    } catch (_) {
      if (stamp == _generation) {
        _failedPolls++;
        _publishWidget(connected: false);
        _publishSurfaces();
        message = 'Connection lost. Looking for the kiosk…';
        if (_failedPolls >= 3) {
          await findKiosks(reconnectId: selected?.id, keepMessage: true);
        } else {
          notifyListeners();
        }
      }
    } finally {
      if (stamp == _generation) {
        _polling = false;
        _schedulePoll();
      }
    }
  }

  Future<void> changeControl(TimerControl reviewed, String action) async {
    final current = timer?.control;
    if (demoMode || !canUseOperatorControls || current == null) return;
    if (current.revision != reviewed.revision) {
      _notice('Timer control changed. Refresh and try again.');
      return;
    }
    final allowed = switch (action) {
      'enable' => canAdminister && !current.enabled,
      'disable' => canAdminister && current.enabled,
      'take' => current.enabled && current.holder == null,
      'release' =>
        current.enabled &&
            current.holder != null &&
            (canAdminister || current.mine),
      _ => false,
    };
    if (!allowed) return;
    await _action(() async {
      // Refresh even on an ambiguous result. The control reply alone doesn't
      // include any timer changes made by the previous holder.
      _needsRevalidation = true;
      await _request(
        'timer/control',
        body: {'action': action, 'revision': reviewed.revision},
      );
      _acceptTimer(await _request('timer'));
    });
  }

  Future<void> command(String name, [Json args = const {}]) async {
    if (_restricted || reconnecting) return;
    if (timer?.needsControl == true && name != 'hold') {
      _notice('Take control of the timer before making this change.');
      return;
    }
    if (timer?.held == true &&
        ![
          'releaseHold',
          'cue',
          'clearCue',
          'settings',
          'display',
        ].contains(name)) {
      _notice(
        'Emergency hold is active. Release the hold before changing playback.',
      );
      return;
    }
    await _action(() async {
      final current = timer;
      if (current == null || _restricted) return;
      final data = await _request('timer', body: current.command(name, args));
      _acceptTimer(data);
      unawaited(operatorSettings.feedback(OperatorFeedback.command));
    });
  }

  Future<void> adjustTime(int seconds) async {
    if (supportsProduction && seconds != 0 && seconds.abs() <= 86400) {
      await command('adjust', {'seconds': seconds});
      return;
    }
    final accepted = demoMode ? [15, 30, 60, 120, 300] : [60, 120, 300];
    if (!accepted.contains(seconds.abs()) || _restricted || reconnecting) {
      return;
    }
    if (demoMode || seconds.abs() == 60) {
      await command('adjust', {'seconds': seconds});
      return;
    }
    await _action(() async {
      final original = timer;
      if (original == null) return;
      for (var step = 0; step < seconds.abs() ~/ 60; step++) {
        final current = timer;
        if (current == null ||
            current.index != original.index ||
            current.name != original.name ||
            current.needsControl ||
            _restricted ||
            !_available) {
          return;
        }
        final data = await _request(
          'timer',
          body: current.command('adjust', {'seconds': seconds.sign * 60}),
        );
        _acceptTimer(data);
        notifyListeners();
      }
      unawaited(operatorSettings.feedback(OperatorFeedback.command));
    });
  }

  Future<Kiosk?> verifyPairingLocator(PairingLocator locator) async {
    final from = page;
    if (busy || !_available || demoMode) return null;
    if (from != Page.kiosks && from != Page.network) return null;
    Kiosk? matching;
    await _action(() async {
      for (final address in locator.addresses) {
        try {
          final candidate = await api.inspect(
            address,
            from == Page.network || address == _link?.address
                ? bluetoothName(locator.id)
                : address.host,
          );
          if (candidate.id != locator.id) continue;
          if (!_available || page != from) return;
          matching = candidate;
          if (address != _link?.address) {
            online[candidate.id] = candidate;
            _candidates[candidate.id] = [candidate];
          }
          return;
        } catch (_) {
          /* Try the next locator address. */
        }
      }
      throw const ApiException(
        400,
        'Could not verify the kiosk identity from this QR code.',
      );
    });
    return matching;
  }

  /// First-run setup with a code, or next to a kiosk without a screen. Until
  /// the kiosk accepts the new administrator this is only a verified candidate.
  /// No session or token is persisted.
  Future<void> connectSetupLocator(PairingLocator locator) async {
    if (locator.setupToken == null && !_claiming) return;
    final from = page;
    final kiosk = await verifyPairingLocator(locator);
    if (kiosk == null || page != from || !_available) return;
    await _action(() async {
      final stamp = _generation;
      final result = await api.request(kiosk, 'auth/status');
      if (stamp != _generation || _disposed || !_available) return;
      if (_claiming && result.json['nearbySetup'] != true) {
        throw const ApiException(409, _windowOver);
      }
      if (result.json['setupRequired'] != true ||
          !_claiming && result.json['setupTokenRequired'] != true) {
        throw const ApiException(
          409,
          'This setup QR is no longer valid. Scan the TV again.',
        );
      }
      _scanGeneration++;
      _rescan?.cancel();
      _scanTimeout?.cancel();
      _queue.clear();
      selected = kiosk;
      _setupToken = locator.setupToken;
      role = 'admin';
      setupRequired = true;
      page = Page.login;
      timer = null;
      unawaited(device.stopDiscovery().catchError((_) {}));
    });
  }

  /// Independent read-only checks, retaining each kiosk's own verified identity
  /// and session. Dashboard polling does not change the selected live kiosk.
  Future<List<KioskOverview>> refreshDashboard() async {
    if (!_available || demoMode) return [];
    final entries = saved.values.toList();
    Future<KioskOverview> inspect(SavedKiosk entry) async {
      if (entry.cookie == null) {
        return KioskOverview(entry.id, error: 'Sign in required');
      }
      try {
        final candidate = selected?.id == entry.id
            ? selected!
            : await api.inspect(entry.address, entry.name);
        if (candidate.id != entry.id) {
          return KioskOverview(entry.id, error: 'Identity changed');
        }
        final response = await api.request(
          candidate,
          'timer',
          cookie: entry.cookie,
        );
        return KioskOverview(
          entry.id,
          snapshot: TimerSnapshot(response.json),
          syncedAt: DateTime.now(),
        );
      } on ApiException catch (error) {
        return KioskOverview(
          entry.id,
          error: error.status == 401 ? 'Sign in required' : 'Kiosk unavailable',
        );
      } catch (_) {
        return KioskOverview(entry.id, error: 'Kiosk unavailable');
      }
    }

    for (var i = 0; i < entries.length; i += 4) {
      final batch = entries.skip(i).take(4).toList();
      final results = await Future.wait(batch.map(inspect));
      if (!_available) return [];
      for (var j = 0; j < batch.length; j++) {
        if (saved[batch[j].id]?.cookie == batch[j].cookie) {
          overviews[batch[j].id] = results[j];
        }
      }
    }
    overviews.removeWhere((id, _) => !saved.containsKey(id));
    return overviews.values.toList();
  }

  Future<PlanPreview?> previewPlan(String id) async {
    if (!supportsProduction || !canOperate || demoMode) return null;
    PlanPreview? preview;
    await _action(() async {
      preview = PlanPreview(await _request('timer/plan', body: {'id': id}));
    });
    return preview;
  }

  Future<Json?> productionRead(String path) async {
    if (!supportsProduction || demoMode) return null;
    Json? result;
    await _action(() async {
      result = await _request(path);
    });
    return result;
  }

  bool get supportsCues => !demoMode && timer?.automation != null;

  Future<CueSettings?> readCues() async {
    if (!supportsCues || page != Page.timer || reconnecting) return null;
    CueSettings? settings;
    await _action(() async {
      settings = CueSettings(await _request('cues'));
    });
    return settings;
  }

  Future<CueSettings?> _changeCues(String path, Json body) async {
    if (!supportsCues || !canUseOperatorControls) return null;
    CueSettings? result;
    await _action(() async {
      result = CueSettings(await _request(path, body: body));
    });
    // A cue reply is not a timer snapshot. Refresh the console immediately,
    // including after a conflict, without replaying an unconfirmed write.
    if (page == Page.timer) await retryConnection();
    return result;
  }

  Future<CueSettings?> enableCues(bool enabled) async {
    final status = timer?.automation;
    if (enabled && (!canSendProductionCommand || status?['configured'] != true)) {
      return null;
    }
    return _changeCues('cues/enabled', {
      'enabled': enabled,
      if (enabled) 'revision': status?['revision'],
    });
  }

  Future<CueSettings?> saveCueConnection(
    CueSettings settings,
    Json? connection,
  ) async {
    if (!canAdminister) return null;
    return _changeCues('cues/connections', {
      'revision': settings.revision,
      'connection': connection,
    });
  }

  Future<CueSettings?> saveCues(CueSettings settings, List<Json> cues) async {
    if (!canAdminister || settings.serviceId != timer?.data['id']) return null;
    return _changeCues('cues', {
      'revision': settings.revision,
      'serviceId': settings.serviceId,
      'cues': cues,
    });
  }

  Future<CueSettings?> testCue(CueSettings settings, String id) async {
    if (!canAdminister ||
        !canSendProductionCommand ||
        timer?.held == true ||
        settings.serviceId != timer?.data['id']) {
      return null;
    }
    return _changeCues('cues/test', {
      'revision': settings.revision,
      'serviceId': settings.serviceId,
      'id': id,
    });
  }

  Future<bool> saveOperator({
    required String username,
    required String role,
    String? password,
  }) async {
    if (!supportsProduction || !canAdminister || demoMode) return false;
    var success = false;
    await _action(() async {
      await _request(
        'operators',
        body: {'username': username, 'role': role, 'password': ?password},
      );
      success = true;
    });
    return success;
  }

  Future<bool> removeOperator(String username) async {
    if (!supportsProduction || !canAdminister || demoMode) return false;
    var success = false;
    await _action(() async {
      await _request('operators/remove', body: {'username': username});
      success = true;
    });
    return success;
  }

  /// What one Planning Center person, or without an [id] somebody new, may do.
  Future<bool> setAccess(String? id, String role) async {
    if (!supportsProduction || !canAdminister || demoMode) return false;
    var success = false;
    await _action(() async {
      await _request(
        id == null ? 'operators/new-people' : 'operators/people',
        body: {'id': ?id, 'role': role},
      );
      success = true;
    });
    return success;
  }

  Future<void> showPairingQr() async {
    if (!supportsProduction || !canOperate || demoMode) return;
    await _action(() async {
      await _request('pairing/showqr', body: {});
    });
  }

  String diagnosticReport() => redactedDiagnosticReport(
    diagnostics,
    monitoredKiosks: overviews.length,
    companionEnabled: operatorSettings.companionEnabled,
    liveActivityEnabled: operatorSettings.liveActivityEnabled,
  );

  Future<bool> connectPlanningCenter() async {
    if (!supportsPcoSignIn ||
        !canAdminister ||
        demoMode ||
        page != Page.timer ||
        _restricted) {
      return false;
    }
    var completed = false;
    await _action(() async {
      final stamp = _generation;
      final start = await _request('pco/oauth/start', body: {});
      final url = start['url'];
      if (url is! String) {
        throw const ApiException(
          502,
          'The kiosk did not provide a sign-in URL.',
        );
      }
      final callback = await pcoSignIn.authorize(url, scope: pcoConnectScope);
      await _unlocked();
      if (stamp != _generation || _disposed || operatorSettings.locked) return;
      final result = await _request('pco/oauth/finish', body: callback);
      if (result['connected'] != true) {
        throw const ApiException(
          502,
          'Planning Center sign-in could not be verified.',
        );
      }
      pcoConnected = true;
      completed = true;
    });
    return completed;
  }

  /// The app can lock itself while the sign-in browser is in front. The code
  /// stays in memory and reaches the kiosk only after the person unlocks.
  Future<void> _unlocked() {
    final done = Completer<void>();
    void check() {
      if (operatorSettings.locked && !_disposed) return;
      operatorSettings.removeListener(check);
      if (!done.isCompleted) done.complete();
    }

    operatorSettings.addListener(check);
    check();
    return done.future;
  }

  Future<bool> disconnectPlanningCenter() async {
    if (!supportsPcoSignIn || !canAdminister || _restricted || demoMode) {
      return false;
    }
    var completed = false;
    await _action(() async {
      final data = await _request('pco/oauth/disconnect', body: {});
      if (data['connected'] == false) {
        pcoConnected = false;
        completed = true;
      }
    });
    return completed;
  }

  Future<void> refreshServices() => _action(() async {
    services = jsonList((await _request('state'))['services']);
  });
  Future<List<Json>?> importablePlans() async {
    List<Json>? result;
    await _action(() async {
      final groups = jsonList((await _request('pco/plans'))['groups']);
      result = [
        for (final group in groups)
          for (final type in jsonList(group['serviceTypes']))
            for (final plan in jsonList(type['plans']))
              if (plan['existing'] != true) {...plan, 'typeName': type['name']},
      ];
    });
    return result;
  }

  Future<void> importPlan(String id) async {
    if (_restricted || reconnecting) return;
    await _action(() async {
      await _request(
        'pco/import',
        body: {
          'planIds': [id],
        },
      );
      services = jsonList((await _request('state'))['services']);
    });
  }

  Future<void> idle() async {
    if (!canSendProductionCommand) return;
    await _action(() async {
      await _request(
        'deselect',
        body: {
          if (supportsProduction && timer != null) 'revision': timer!.revision,
        },
      );
      _acceptTimer(await _request('timer'));
      unawaited(operatorSettings.feedback(OperatorFeedback.command));
    });
  }

  Future<void> practicePairing() async {
    if (!demoMode || busy || !_available) return;
    if (selected != null && saved.containsKey(selected!.id)) await logout();
    saved.clear();
    await _save();
    await findKiosks();
  }

  Future<void> logout() => _action(() async {
    await _request('auth/logout', body: {});
    page = Page.login;
    timer = null;
    _publishWidget(clear: true);
    _publishSurfaces(clear: true);
    setupRequired = false;
    unawaited(device.keepAwake(false).catchError((_) {}));
  });

  String _error(Object error, String fallback) =>
      error is ApiException ? error.message : fallback;
  @override
  void dispose() {
    operatorSettings.removeListener(_operatorChanged);
    _publishSurfaces(clear: true);
    _disposed = true;
    _generation++;
    _scanGeneration++;
    _endNetworkSetup();
    _poll?.cancel();
    _rescan?.cancel();
    _scanTimeout?.cancel();
    unawaited(_discovery?.cancel() ?? Future.value());
    unawaited(device.stopDiscovery().catchError((_) {}));
    unawaited(device.keepAwake(false).catchError((_) {}));
    super.dispose();
  }
}

class _Superseded implements Exception {
  const _Superseded();
}
