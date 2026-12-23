import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'models.dart';

class PlanPreview {
  PlanPreview(this.data)
    : items = List.unmodifiable(jsonList(data['items'])),
      times = List.unmodifiable(jsonList(data['times']));
  final Json data;
  final List<Json> items, times;
  String get id => data['id'] as String;
  String get name => data['name'] as String? ?? 'Rehearsal';
  String? get hash => data['planHash'] as String?;
  bool get changed => data['changed'] == true;
  bool get loaded => data['loaded'] == true;
}

class KioskOverview {
  const KioskOverview(this.id, {this.snapshot, this.syncedAt, this.error});
  final String id;
  final TimerSnapshot? snapshot;
  final DateTime? syncedAt;
  final String? error;
  bool get online => snapshot != null && error == null;
}

class PairingLocator {
  const PairingLocator(this.id, this.addresses, {this.setupToken});
  final String id;
  final List<Uri> addresses;
  final String? setupToken;
  factory PairingLocator.parse(String value) {
    if (value.length > 2048) {
      throw const FormatException('Invalid kiosk QR code.');
    }
    final uri = Uri.tryParse(value);
    if (uri == null ||
        uri.scheme != 'servicetimer' ||
        uri.host != 'pair' ||
        uri.userInfo.isNotEmpty ||
        uri.path.isNotEmpty ||
        uri.hasFragment) {
      throw const FormatException('Invalid kiosk QR code.');
    }
    final fields = uri.queryParametersAll;
    if (fields['id']?.length != 1 || (fields['setupToken']?.length ?? 0) > 1) {
      throw const FormatException('Invalid kiosk QR code.');
    }
    final token = uri.queryParameters['setupToken'];
    if (token != null && !RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(token)) {
      throw const FormatException('Invalid kiosk setup code.');
    }
    final fingerprint = uri.queryParameters['id'];
    if (fingerprint == null || base64Decode(fingerprint).length != 32) {
      throw const FormatException('Invalid kiosk identity in QR code.');
    }
    final addresses = uri.queryParametersAll['address'] ?? const [];
    if (addresses.isEmpty || addresses.length > 5) {
      throw const FormatException('Invalid kiosk addresses in QR code.');
    }
    return PairingLocator(
      fingerprint,
      List.unmodifiable(addresses.map(kioskAddress).toSet()),
      setupToken: token,
    );
  }
}

class KioskLabel {
  const KioskLabel({this.name = '', this.group = ''});
  final String name, group;
  Json toJson() => {'name': name, 'group': group};
  factory KioskLabel.fromJson(Json json) => KioskLabel(
    name: (json['name'] as String? ?? '').trim(),
    group: (json['group'] as String? ?? '').trim(),
  );
}

enum ControlPanel { adjustments, scheduling, production, order }

class ServiceReminder {
  const ServiceReminder({
    required this.id,
    required this.title,
    required this.fireAt,
  });
  final String id, title;
  final DateTime fireAt;
  Json toJson() => {
    'id': id,
    'title': title,
    'fireAtMs': fireAt.millisecondsSinceEpoch,
  };
  factory ServiceReminder.fromJson(Json json) => ServiceReminder(
    id: json['id'] as String,
    title: json['title'] as String,
    fireAt: DateTime.fromMillisecondsSinceEpoch(json['fireAtMs'] as int),
  );
}

/// All companion and notification payloads contain only display information,
/// state revision and opaque verified kiosk identity. No session cookie or
/// Planning Center credential is shared with a companion or system surface.
class ProductionPlatform {
  static const channel = MethodChannel('servicetimer/production');

  Future<bool> notificationsAvailable() async =>
      await channel.invokeMethod<bool>('notificationsAvailable') ?? false;
  Future<bool> requestLiveActivity() async =>
      await channel.invokeMethod<bool>('requestLiveActivity') ?? false;
  Future<bool> requestNotifications() async =>
      await channel.invokeMethod<bool>('requestNotifications') ?? false;
  Future<void> scheduleReminder(ServiceReminder reminder) =>
      channel.invokeMethod<void>('scheduleReminder', reminder.toJson());
  Future<void> cancelReminder(String id) =>
      channel.invokeMethod<void>('cancelReminder', id);
  Future<void> updateLiveActivity(Json? snapshot) =>
      channel.invokeMethod<void>('updateLiveActivity', snapshot);
  Future<void> updateCompanion(Json? snapshot) =>
      channel.invokeMethod<void>('updateCompanion', snapshot);
  Future<void> shareDiagnostics(String report) =>
      channel.invokeMethod<void>('shareDiagnostics', report);
  void setCommandHandler(Future<Json> Function(Json)? handler) {
    channel.setMethodCallHandler(
      handler == null
          ? null
          : (call) async {
              if (call.method != 'companionCommand' || call.arguments is! Map) {
                throw MissingPluginException();
              }
              return handler(Map<String, dynamic>.from(call.arguments as Map));
            },
    );
  }
}

Json displaySnapshot(
  TimerSnapshot timer, {
  required String identity,
  required String kioskName,
  required bool controlsEnabled,
  required DateTime now,
  required DateTime? synchronizedAt,
}) {
  final remaining = timer.remaining();
  return {
    'identity': identity,
    'kioskName': kioskName,
    'service': timer.name,
    'title': timer.title,
    'next': timer.nextTitle,
    'running': timer.running,
    'held': timer.held,
    if (timer.supportsTimingModes) 'timingMode': timer.timingModeLabel,
    'cue': timer.stageCue,
    'remainingMs': remaining,
    'deadlineMs': timer.running ? now.millisecondsSinceEpoch + remaining : null,
    'warningSeconds': timer.warning,
    'revision': timer.revision,
    'index': timer.index,
    'itemCount': timer.items.length,
    'controlsEnabled': controlsEnabled,
    'synchronizedAtMs': (synchronizedAt ?? now).millisecondsSinceEpoch,
  };
}

String redactedDiagnosticReport(
  Json diagnostics, {
  required int monitoredKiosks,
  required bool companionEnabled,
  required bool liveActivityEnabled,
}) {
  const allowed = [
    'quality',
    'lastSynchronized',
    'latencyMs',
    'failedPolls',
    'pairedKiosks',
    'visibleKiosks',
    'scanning',
    'reconnecting',
    'demo',
    'discoveryAvailable',
    'widgetError',
    'settingsError',
  ];
  return const JsonEncoder.withIndent('  ').convert({
    'app': 'Service Timer',
    'reportVersion': 1,
    'createdAt': DateTime.now().toIso8601String(),
    'platform': defaultTargetPlatform.name,
    'monitoredKiosks': monitoredKiosks,
    'companionEnabled': companionEnabled,
    'liveActivityEnabled': liveActivityEnabled,
    'diagnostics': {
      for (final key in allowed)
        if (diagnostics.containsKey(key)) key: diagnostics[key],
    },
  });
}
