import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

import '../ui/localization.dart';
import 'models.dart';
import 'production.dart';

enum OperatorTheme { system, light, dark, amoled }

enum ConnectionQuality { unknown, excellent, good, poor, reconnecting, offline }

enum OperatorFeedback { command, warning, overtime }

/// Separate from the secure kiosk session store. Only device preferences and
/// explicitly enabled, credential-free widget snapshots travel on this bridge.
class OperatorPlatform {
  static const _channel = MethodChannel('servicetimer/operator');
  final LocalAuthentication _auth = LocalAuthentication();

  Future<Json> loadPreferences() async {
    final raw = await _channel.invokeMethod<String>('loadPreferences');
    if (raw == null) return {};
    return Map<String, dynamic>.from(jsonDecode(raw) as Map);
  }

  Future<void> savePreferences(Json values) =>
      _channel.invokeMethod<void>('savePreferences', jsonEncode(values));

  Future<bool> biometricAvailable() async =>
      (await _auth.getAvailableBiometrics()).isNotEmpty;

  Future<bool> authenticate({
    required bool biometricOnly,
    required String reason,
  }) =>
      _auth.authenticate(localizedReason: reason, biometricOnly: biometricOnly);

  Future<void> writeWidget(Json? snapshot) => _channel.invokeMethod<void>(
    'writeWidget',
    snapshot == null ? null : jsonEncode(snapshot),
  );

  Future<void> feedback(OperatorFeedback value) => switch (value) {
    OperatorFeedback.command => HapticFeedback.selectionClick(),
    OperatorFeedback.warning => HapticFeedback.mediumImpact(),
    OperatorFeedback.overtime => HapticFeedback.heavyImpact(),
  };
}

class OperatorSettings extends ChangeNotifier {
  OperatorSettings({
    OperatorPlatform? platform,
    ProductionPlatform? productionPlatform,
  }) : platform = platform ?? OperatorPlatform(),
       productionPlatform = productionPlatform ?? ProductionPlatform();

  final OperatorPlatform platform;
  final ProductionPlatform productionPlatform;
  Map<String, KioskLabel> kioskLabels = const {};
  List<ControlPanel> controlPanels = ControlPanel.values;
  Set<ControlPanel> hiddenPanels = const {};
  List<ServiceReminder> reminders = const [];
  bool liveActivityEnabled = false, companionEnabled = false;
  String kioskName(String id, String fallback) =>
      kioskLabels[id]?.name.isNotEmpty == true
      ? kioskLabels[id]!.name
      : fallback;
  String kioskGroup(String id) => kioskLabels[id]?.group ?? '';
  bool loaded = false;
  OperatorTheme theme = OperatorTheme.dark;
  String? locale;
  bool haptics = true,
      reducedMotion = false,
      colorblind = false,
      onboardingSeen = false,
      biometricEnabled = false,
      observerMode = false,
      controlsLocked = false,
      widgetEnabled = false;
  bool locked = false,
      authenticating = false,
      settingsError = false,
      widgetError = false;
  int adjustmentSeconds = 60;
  Set<String> favoriteIds = const {};
  Future<void>? _initialization;
  Future<void> _writes = Future.value(), _widgetWrites = Future.value();
  Json? _lastWidget;
  DateTime? _lastWidgetWrite;

  Future<void> initialize() => _initialization ??= _load();
  Future<void> _load() async {
    try {
      final data = await platform.loadPreferences();
      theme =
          OperatorTheme.values
              .where((value) => value.name == data['theme'])
              .firstOrNull ??
          theme;
      locale = data['locale'] is String ? data['locale'] as String : null;
      haptics = data['haptics'] != false;
      reducedMotion = data['reducedMotion'] == true;
      colorblind = data['colorblind'] == true;
      onboardingSeen = data['onboardingSeen'] == true;
      biometricEnabled = data['biometricEnabled'] == true;
      locked = biometricEnabled;
      observerMode = data['observerMode'] == true;
      controlsLocked = data['controlsLocked'] == true;
      widgetEnabled = data['widgetEnabled'] == true;
      liveActivityEnabled = data['liveActivityEnabled'] == true;
      companionEnabled = data['companionEnabled'] == true;
      if (data['kioskLabels'] is Map) {
        kioskLabels = Map.unmodifiable({
          for (final entry in (data['kioskLabels'] as Map).entries)
            if (entry.key is String && entry.value is Map)
              entry.key as String: KioskLabel.fromJson(
                Map<String, dynamic>.from(entry.value as Map),
              ),
        });
      }
      if (data['controlPanels'] is List) {
        controlPanels = [
          ...{
            for (final name in data['controlPanels'] as List)
              for (final panel in ControlPanel.values)
                if (panel.name == name) panel,
            ...ControlPanel.values,
          },
        ];
      }
      if (data['hiddenPanels'] is List) {
        hiddenPanels = {
          for (final name in data['hiddenPanels'] as List)
            for (final panel in ControlPanel.values)
              if (panel.name == name && panel != ControlPanel.production) panel,
        };
      }
      if (data['reminders'] is List) {
        reminders = List.unmodifiable(
          jsonList(data['reminders'])
              .map(ServiceReminder.fromJson)
              .where((entry) => entry.fireAt.isAfter(DateTime.now())),
        );
      }
      final increment = data['adjustmentSeconds'];
      if ([15, 30, 60, 120, 300].contains(increment)) {
        adjustmentSeconds = increment as int;
      }
      favoriteIds = Set.unmodifiable(
        (data['favoriteIds'] is List ? data['favoriteIds'] as List : const [])
            .whereType<String>()
            .take(64),
      );
      if (locked || !widgetEnabled) {
        unawaited(publishWidget(null, connected: false, kioskName: null));
      }
    } on MissingPluginException {
      // Widget tests, and platforms outside the Android/iOS deployment scope.
    } catch (_) {
      settingsError = true;
    } finally {
      loaded = true;
      notifyListeners();
    }
  }

  Json toJson() => {
    'theme': theme.name,
    'locale': locale,
    'haptics': haptics,
    'reducedMotion': reducedMotion,
    'colorblind': colorblind,
    'onboardingSeen': onboardingSeen,
    'biometricEnabled': biometricEnabled,
    'observerMode': observerMode,
    'controlsLocked': controlsLocked,
    'widgetEnabled': widgetEnabled,
    'liveActivityEnabled': liveActivityEnabled,
    'companionEnabled': companionEnabled,
    'kioskLabels': {
      for (final entry in kioskLabels.entries) entry.key: entry.value.toJson(),
    },
    'controlPanels': controlPanels.map((value) => value.name).toList(),
    'hiddenPanels': hiddenPanels.map((value) => value.name).toList(),
    'reminders': reminders.map((value) => value.toJson()).toList(),
    'adjustmentSeconds': adjustmentSeconds,
    'favoriteIds': favoriteIds.toList(),
  };

  Future<void> _persist() {
    final data = toJson();
    notifyListeners();
    return _writes = _writes.then((_) async {
      try {
        await platform.savePreferences(data);
        if (settingsError) {
          settingsError = false;
          notifyListeners();
        }
      } on MissingPluginException {
        // Test environments can use settings in memory.
      } catch (_) {
        settingsError = true;
        notifyListeners();
      }
    });
  }

  Future<void> setKioskLabel(String id, KioskLabel label) {
    final next = {...kioskLabels};
    if (label.name.isEmpty && label.group.isEmpty) {
      next.remove(id);
    } else {
      next[id] = label;
    }
    kioskLabels = Map.unmodifiable(next);
    return _persist();
  }

  Future<void> setControlLayout(
    List<ControlPanel> panels,
    Set<ControlPanel> hidden,
  ) {
    controlPanels = [
      ...{...panels, ...ControlPanel.values},
    ];
    hiddenPanels = {...hidden}..remove(ControlPanel.production);
    return _persist();
  }

  Future<bool> setLiveActivity(bool enabled) async {
    if (enabled && !await productionPlatform.requestLiveActivity()) {
      return false;
    }
    liveActivityEnabled = enabled;
    if (!enabled) await productionPlatform.updateLiveActivity(null);
    await _persist();
    return true;
  }

  Future<void> setCompanionEnabled(bool enabled) async {
    companionEnabled = enabled;
    if (!enabled) await productionPlatform.updateCompanion(null);
    await _persist();
  }

  Future<bool> addReminder(ServiceReminder reminder) async {
    if (!reminder.fireAt.isAfter(DateTime.now()) ||
        !await productionPlatform.requestNotifications()) {
      return false;
    }
    await productionPlatform.scheduleReminder(reminder);
    reminders = List.unmodifiable([
      ...reminders.where((entry) => entry.id != reminder.id),
      reminder,
    ]);
    await _persist();
    return true;
  }

  Future<void> cancelReminder(String id) async {
    await productionPlatform.cancelReminder(id);
    reminders = List.unmodifiable(reminders.where((entry) => entry.id != id));
    await _persist();
  }

  Future<void> setTheme(OperatorTheme value) {
    theme = value;
    return _persist();
  }

  Future<void> setLocale(String? value) {
    locale = value;
    return _persist();
  }

  Future<void> setHaptics(bool value) {
    haptics = value;
    return _persist();
  }

  Future<void> setReducedMotion(bool value) {
    reducedMotion = value;
    return _persist();
  }

  Future<void> setColorblind(bool value) {
    colorblind = value;
    return _persist();
  }

  Future<void> setOnboardingSeen(bool value) {
    onboardingSeen = value;
    return _persist();
  }

  Future<void> setAdjustmentSeconds(int value) {
    if (![15, 30, 60, 120, 300].contains(value)) {
      throw ArgumentError.value(value);
    }
    adjustmentSeconds = value;
    return _persist();
  }

  Future<void> toggleFavorite(String id) {
    final next = {...favoriteIds};
    if (!next.remove(id) && next.length < 64) next.add(id);
    favoriteIds = Set.unmodifiable(next);
    return _persist();
  }

  Future<void> setObserverMode(bool value) {
    observerMode = value;
    return _persist();
  }

  Future<void> setControlsLocked(bool value) {
    controlsLocked = value;
    return _persist();
  }

  Future<void> setWidgetEnabled(bool value) async {
    widgetEnabled = value;
    if (!value) {
      unawaited(publishWidget(null, connected: false, kioskName: null));
    }
    await _persist();
  }

  Future<bool> biometricAvailable() async {
    try {
      return await platform.biometricAvailable();
    } catch (_) {
      return false;
    }
  }

  String get language =>
      locale ??
      ServiceTimerStrings.preferred(
        PlatformDispatcher.instance.locales.map((value) => value.languageCode),
      );

  String get _reason =>
      ServiceTimerStrings(language).tr('Unlock Service Timer');
  Future<bool> _authenticate({required bool biometricOnly}) async {
    if (authenticating) return false;
    authenticating = true;
    notifyListeners();
    try {
      return await platform.authenticate(
        biometricOnly: biometricOnly,
        reason: _reason,
      );
    } catch (_) {
      return false;
    } finally {
      authenticating = false;
      notifyListeners();
    }
  }

  Future<bool> setBiometricEnabled(bool value) async {
    if (value == biometricEnabled) return true;
    if (value && !await biometricAvailable()) return false;
    if (!await _authenticate(biometricOnly: value)) return false;
    biometricEnabled = value;
    locked = false;
    await _persist();
    if (settingsError) {
      biometricEnabled = !value;
      notifyListeners();
      return false;
    }
    return true;
  }

  void lock() {
    if (!biometricEnabled || authenticating || locked) return;
    locked = true;
    unawaited(publishWidget(null, connected: false, kioskName: null));
    notifyListeners();
  }

  Future<bool> unlock() async {
    if (!locked) return true;
    if (!await _authenticate(biometricOnly: false)) return false;
    locked = false;
    notifyListeners();
    return true;
  }

  Future<bool> authenticate() => unlock();

  Future<void> feedback(OperatorFeedback value) async {
    if (!haptics || locked) return;
    try {
      await platform.feedback(value);
    } catch (_) {}
  }

  /// A widget can display a cached countdown, but it never controls a kiosk.
  /// Publish only opted-in data, with a synchronization timestamp and no IDs,
  /// addresses, credentials, session tokens, or raw service records.
  Future<void> publishWidget(
    TimerSnapshot? timer, {
    required bool connected,
    required String? kioskName,
    DateTime? synchronizedAt,
  }) {
    final now = DateTime.now();
    Json? payload;
    if (widgetEnabled && !locked && timer != null && timer.items.isNotEmpty) {
      final remaining = timer.remaining();
      payload = {
        'service': timer.name,
        'title': timer.title,
        if (timer.hasTitleLabel) 'titleLabel': true,
        'next': timer.nextTitle,
        'kioskName': kioskName,
        'running': timer.running,
        'remainingMs': remaining,
        'deadlineMs': timer.running
            ? now.millisecondsSinceEpoch + remaining
            : null,
        'synchronizedAtMs': (synchronizedAt ?? now).millisecondsSinceEpoch,
        'warningSeconds': timer.warning,
        'connected': connected,
        'locale': locale,
      };
    }
    final previous = _lastWidget;
    final lastWrite = _lastWidgetWrite;
    if (payload == null &&
        previous == null &&
        lastWrite != null &&
        !widgetError) {
      return _widgetWrites;
    }
    if (payload != null &&
        previous != null &&
        lastWrite != null &&
        !widgetError &&
        now.difference(lastWrite) < const Duration(seconds: 60)) {
      const keys = [
        'service',
        'title',
        'titleLabel',
        'next',
        'kioskName',
        'running',
        'warningSeconds',
        'connected',
        'locale',
      ];
      final sameFields = keys.every((key) => payload![key] == previous[key]);
      final timeKey = payload['running'] == true ? 'deadlineMs' : 'remainingMs';
      if (sameFields &&
          ((payload[timeKey] as int) - (previous[timeKey] as int)).abs() <
              1000) {
        return _widgetWrites;
      }
    }
    _lastWidget = payload;
    _lastWidgetWrite = now;
    return _widgetWrites = _widgetWrites.then((_) async {
      try {
        await platform.writeWidget(payload);
        if (widgetError) {
          widgetError = false;
          notifyListeners();
        }
      } on MissingPluginException {
        // No native widget host in a Flutter widget test.
      } catch (_) {
        widgetError = true;
        notifyListeners();
      }
    });
  }
}
