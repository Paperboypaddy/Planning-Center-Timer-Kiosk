import 'dart:async';
import 'dart:collection';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'models.dart';
import 'platform.dart';

enum Page { kiosks, login, timer }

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
  TimerController(this.api, this.device);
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
    _discovery = device.discoveries.listen(
      (event) {
        if (event['error'] != null) {
          _notice(
            'Local discovery is unavailable. You can enter an address manually.',
          );
        } else if (page == Page.kiosks && _active) {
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
    await findKiosks();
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
      _poll?.cancel();
      _rescan?.cancel();
      _scanTimeout?.cancel();
      await device.stopDiscovery().catchError((_) {});
      await device.keepAwake(false).catchError((_) {});
      return;
    }
    if (_disposed) return;
    if (page == Page.kiosks && !busy) {
      await scan();
    }
    if (page == Page.timer) {
      await device.keepAwake(true).catchError((_) {});
      _schedulePoll(Duration.zero);
    }
  }

  Future<void> findKiosks({
    String? reconnectId,
    bool keepMessage = false,
  }) async {
    _generation++;
    _reconnectId = reconnectId;
    _poll?.cancel();
    _rescan?.cancel();
    _scanTimeout?.cancel();
    unawaited(device.keepAwake(false).catchError((_) {}));
    page = Page.kiosks;
    selected = null;
    timer = null;
    busy = false;
    _polling = false;
    if (!keepMessage) message = null;
    if (_active) {
      await scan();
    } else {
      notifyListeners();
    }
  }

  Future<void> scan() async {
    if (!_active || _disposed || page != Page.kiosks || busy) return;
    final stamp = ++_scanGeneration;
    _queue.clear();
    _seen.clear();
    _candidates.clear();
    scanning = true;
    notifyListeners();
    await device.stopDiscovery().catchError((_) {});
    if (stamp != _scanGeneration || _disposed || page != Page.kiosks) return;
    try {
      await device.startDiscovery();
    } catch (_) {
      _notice('Discovery is unavailable. Enter an address manually.');
    }
    for (final kiosk in saved.values) {
      _enqueue(kiosk.address, kiosk.name);
    }
    for (final entry in _manualAddresses.entries) {
      _enqueue(entry.key, entry.value);
    }
    _rescan?.cancel();
    _rescan = Timer(const Duration(seconds: 30), () {
      if (page == Page.kiosks) unawaited(scan());
    });
    _scanTimeout?.cancel();
    _scanTimeout = Timer(const Duration(seconds: 6), () {
      if (stamp == _scanGeneration && page == Page.kiosks && !_disposed) {
        online.removeWhere((id, _) => !_candidates.containsKey(id));
        scanning = false;
        notifyListeners();
      }
    });
  }

  void manualAddress(String text) {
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
    while (_probes < 3 &&
        _queue.isNotEmpty &&
        page == Page.kiosks &&
        _active &&
        !_disposed) {
      final (address, name, manual) = _queue.removeFirst();
      final stamp = _scanGeneration;
      _probes++;
      unawaited(() async {
        try {
          final kiosk = await api.inspect(address, name);
          if (_disposed || stamp != _scanGeneration || page != Page.kiosks) {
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
            _reconnectId = null;
            await select(online[kiosk.id]!);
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
    if (busy || _disposed) return null;
    _poll?.cancel();
    _polling = false;
    final stamp = ++_generation;
    final elapsed = Stopwatch()..start();
    busy = true;
    message = null;
    notifyListeners();
    try {
      final result = await api.request(kiosk, 'pairing/start', body: {});
      if (stamp != _generation || _disposed) return null;
      final data = result.json;
      return PairPrompt(
        kiosk,
        data['id'] as String,
        pairingSymbols(kiosk.der, data['nonce'] as String),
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
          address: kiosk.address,
          cookie: saved[kiosk.id]?.cookie,
        );
        await _save();
        if (stamp == _generation) await select(kiosk);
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
    try {
      await _save();
      _notice(null);
    } catch (_) {
      _notice('Could not update secure storage.');
    }
  }

  Future<void> select(Kiosk kiosk) async {
    if (busy || !saved.containsKey(kiosk.id)) return;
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
    page = Page.login;
    setupRequired = false;
    timer = null;
    unawaited(device.stopDiscovery().catchError((_) {}));
    var verified = false;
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
      final chosen = selected!;
      verified = true;
      saved[kiosk.id] = SavedKiosk(
        id: kiosk.id,
        name: entry.name,
        address: chosen.address,
        cookie: saved[kiosk.id]?.cookie,
      );
      await _save();
      if (state['authenticated'] == true) {
        await _openTimer();
      } else {
        setupRequired = state['setupRequired'] == true;
      }
    });
    if (!verified && !_disposed && page == Page.login) {
      await findKiosks(keepMessage: true);
    }
  }

  Future<void> login(String username, String password) => _action(() async {
    await _request(
      setupRequired ? 'auth/setup' : 'auth/login',
      body: {'username': username.trim(), 'password': password},
    );
    await _openTimer();
  });

  Future<void> _openTimer() async {
    final response = await _request('state');
    services = jsonList(response['services']);
    timer = TimerSnapshot(await _request('timer'));
    page = Page.timer;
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
        );
        await _save();
      }
      return result.json;
    } on ApiException catch (e) {
      if (stamp == _generation && e.status == 401 && e.code != 'unauthorized') {
        saved[kiosk.id] = saved[kiosk.id]!.withCookie(null);
        await _save();
        if (stamp == _generation) {
          page = Page.login;
          timer = null;
          setupRequired = false;
          unawaited(device.keepAwake(false).catchError((_) {}));
        }
      }
      rethrow;
    }
  }

  Future<void> _action(Future<void> Function() action) async {
    if (busy || _disposed) return;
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
        message = _error(
          error,
          'Connection interrupted. Check the timer before retrying.',
        );
      }
    } finally {
      if (stamp == _generation) {
        busy = false;
        notifyListeners();
        _schedulePoll();
      }
    }
  }

  void _schedulePoll([Duration delay = const Duration(milliseconds: 800)]) {
    _poll?.cancel();
    if (_active && !_disposed && page == Page.timer && !busy) {
      _poll = Timer(delay, _pollOnce);
    }
  }

  Future<void> _pollOnce() async {
    if (_polling || busy || !_active || page != Page.timer) return;
    final stamp = _generation;
    _polling = true;
    try {
      final data = await _request('timer');
      if (stamp == _generation) {
        timer = TimerSnapshot(data);
        notifyListeners();
      }
    } on ApiException catch (e) {
      if (stamp == _generation) _notice(e.message);
    } catch (_) {
      if (stamp == _generation) {
        final id = selected?.id;
        message = 'Connection lost. Looking for the kiosk…';
        await findKiosks(reconnectId: id, keepMessage: true);
      }
    } finally {
      if (stamp == _generation) {
        _polling = false;
        _schedulePoll();
      }
    }
  }

  Future<void> command(String name, [Json args = const {}]) =>
      _action(() async {
        final current = timer;
        if (current == null) return;
        timer = TimerSnapshot(
          await _request('timer', body: current.command(name, args)),
        );
      });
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

  Future<void> importPlan(String id) => _action(() async {
    await _request(
      'pco/import',
      body: {
        'planIds': [id],
      },
    );
    services = jsonList((await _request('state'))['services']);
  });
  Future<void> idle() => _action(() async {
    await _request('deselect', body: {});
    timer = TimerSnapshot(await _request('timer'));
  });
  Future<void> logout() => _action(() async {
    await _request('auth/logout', body: {});
    page = Page.login;
    timer = null;
    setupRequired = false;
    unawaited(device.keepAwake(false).catchError((_) {}));
  });

  String _error(Object error, String fallback) =>
      error is ApiException ? error.message : fallback;
  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _scanGeneration++;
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
