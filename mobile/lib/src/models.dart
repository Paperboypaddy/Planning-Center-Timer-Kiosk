import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

typedef Json = Map<String, dynamic>;

String certificateId(List<int> der) => base64Encode(sha256.convert(der).bytes);

/// The phone's half of a pairing: a random number and the hash sent first.
({String nonce, String commit}) pairingCommitment([Random? random]) {
  final source = random ?? Random.secure();
  final nonce = base64Encode(List.generate(32, (_) => source.nextInt(256)));
  final commit = base64Url
      .encode(sha256.convert(utf8.encode(nonce)).bytes)
      .replaceAll('=', '');
  return (nonce: nonce, commit: commit);
}

/// Joins the kiosk's number and the phone's into the seed of the symbols.
String pairingSeed(String kioskNonce, String phoneNonce) =>
    base64Encode(sha256.convert(utf8.encode('$kioskNonce.$phoneNonce')).bytes);

String pairingSymbols(List<int> der, String nonce) {
  const alphabet =
      '🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕';
  final pool = alphabet.runes.toList();
  final bytes = sha256.convert([...der, ...base64Decode(nonce)]).bytes;
  return List.generate(
    5,
    (i) => String.fromCharCode(pool.removeAt(bytes[i] % pool.length)),
  ).join(' ');
}

Uri kioskAddress(String input) {
  final trimmed = input.trim();
  final raw = trimmed.contains('://') ? trimmed : 'https://$trimmed';
  final uri = Uri.parse(raw);
  if (uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      (uri.path.isNotEmpty && uri.path != '/') ||
      uri.hasQuery ||
      uri.hasFragment ||
      uri.port < 1 ||
      uri.port > 65535) {
    throw const FormatException(
      'Enter a kiosk hostname or IP address, optionally with a port.',
    );
  }
  return Uri(scheme: 'https', host: uri.host, port: uri.port);
}

class Kiosk {
  const Kiosk({required this.name, required this.address, required this.der});
  final String name;
  final Uri address;
  final Uint8List der;
  String get id => certificateId(der);
}

class SavedKiosk {
  const SavedKiosk({
    required this.id,
    required this.name,
    required this.address,
    this.cookie,
    this.planningCenter = false,
  });
  final String id;
  final String name;
  final Uri address;
  final String? cookie;

  /// The session belongs to a Planning Center account, not a kiosk account.
  final bool planningCenter;
  factory SavedKiosk.fromJson(Json data) => SavedKiosk(
    id: data['id'] as String,
    name: data['name'] as String,
    address: kioskAddress(data['address'] as String),
    cookie: data['cookie'] as String?,
    planningCenter: data['planningCenter'] == true,
  );
  Json toJson() => {
    'id': id,
    'name': name,
    'address': address.toString(),
    'cookie': cookie,
    if (planningCenter) 'planningCenter': true,
  };
  SavedKiosk at(Uri address) => SavedKiosk(
    id: id,
    name: name,
    address: address,
    cookie: cookie,
    planningCenter: planningCenter,
  );
  SavedKiosk withCookie(String? value, {bool planningCenter = false}) =>
      SavedKiosk(
        id: id,
        name: name,
        address: address,
        cookie: value,
        planningCenter: planningCenter,
      );
}

/// Control belongs to one kiosk session. Two phones may show the same name,
/// so only the kiosk's "mine" flag determines who can send commands.
class TimerControl {
  TimerControl(Json data)
    : revision = data['revision'] as String,
      enabled = data['enabled'] == true,
      holder = data['holder'] as String?,
      mine = data['mine'] == true;
  final String revision;
  final String? holder;
  final bool enabled, mine;
}

class TimerSnapshot {
  TimerSnapshot(this.data, {DateTime? receivedAt})
    : control = data['control'] is Json ? TimerControl(data['control']) : null,
      items = List.unmodifiable(jsonList(data['items'])),
      times = List.unmodifiable(jsonList(data['times'])),
      starts = List.unmodifiable(data['starts'] as List<dynamic>? ?? []),
      _receivedAt = receivedAt ?? DateTime.now(),
      _elapsed = Stopwatch()..start();
  final Json data;
  final TimerControl? control;
  bool get needsControl => control?.enabled == true && control?.mine != true;
  final DateTime _receivedAt;
  final Stopwatch _elapsed;
  String get revision => data['revision'] as String? ?? '';
  int get index => (data['index'] as num?)?.toInt() ?? -1;
  String get name => data['name'] as String? ?? '';
  bool get connected => data['connected'] == true;
  bool get running => data['deadline'] != null;
  bool get scheduled => data['schedule'] != null;
  bool get supportsTimingModes =>
      data['capabilities'] is Map && data['capabilities']['timingModes'] == 1;
  bool get anchoredTiming => data['timingMode'] == 'schedule';
  String get timingModeLabel => scheduled
      ? 'Automatic schedule'
      : anchoredTiming
      ? 'End item on time'
      : 'Full item length';
  bool get held => data['hold'] is Map;
  bool get canUndo => data['canUndo'] == true;
  String? get stageCue =>
      data['cue'] is Map ? data['cue']['text'] as String? : null;
  Json? get variance => data['variance'] is Map
      ? Map<String, dynamic>.from(data['variance'] as Map)
      : null;
  Json? get lastAction => data['lastAction'] is Map
      ? Map<String, dynamic>.from(data['lastAction'] as Map)
      : null;
  String? get role =>
      data['account'] is Map ? data['account']['role'] as String? : null;
  bool get supportsProduction =>
      data['capabilities'] is Map &&
      data['capabilities']['productionSuite'] == 1;
  Json? get automation =>
      data['capabilities'] is Map &&
          data['capabilities']['cues'] == 1 &&
          data['automation'] is Json
      ? data['automation'] as Json
      : null;
  int get warning => (data['warning'] as num?)?.toInt() ?? 60;
  bool get showNext => data['showNext'] != false;
  final List<Json> items, times;
  final List<dynamic> starts;

  // Android stops the stopwatch while the phone sleeps. The phone's clock
  // keeps going, so the longer of the two is the time that really passed.
  int get _elapsedMs => max(
    _elapsed.elapsedMilliseconds,
    DateTime.now().difference(_receivedAt).inMilliseconds,
  );
  int remaining([int? elapsedMs]) {
    if (!running) return (data['remaining'] as num?)?.toInt() ?? 0;
    return (data['deadline'] as num).toInt() -
        (data['now'] as num).toInt() -
        (elapsedMs ?? _elapsedMs);
  }

  // A plan can contain an item literally named "Service complete". Only
  // generated labels should be translated by the phone and its companions.
  bool get hasTitleLabel =>
      index < 0 || index >= items.length || items[index]['title'] == null;

  String get title {
    if (index < 0) {
      return items.isNotEmpty && items.first['pre'] == true
          ? 'Pre-service starts in'
          : 'Service starts in';
    }
    return index < items.length
        ? items[index]['title'] as String? ?? 'Untitled item'
        : 'Service complete';
  }

  String? get nextTitle {
    if (!showNext) return null;
    for (var i = index + 1; i < items.length; i++) {
      if (!scheduled || (items[i]['seconds'] as num? ?? 0) > 0) {
        return items[i]['title'] as String?;
      }
    }
    return null;
  }

  Json command(String action, [Json args = const {}]) => {
    ...args,
    'action': action,
    'revision': revision,
    'indexAtClick': index,
  };
}

List<Json> jsonList(dynamic value) => value is List
    ? value.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList()
    : [];

String formatDuration(int seconds) {
  final n = seconds.abs();
  final hours = n ~/ 3600;
  final minutes = (n ~/ 60 % 60).toString().padLeft(2, '0');
  final remainder = (n % 60).toString().padLeft(2, '0');
  return '${seconds < 0 ? '+' : ''}${hours > 0 ? '$hours:' : ''}$minutes:$remainder';
}
