import 'dart:async';
import 'dart:typed_data';

import '../ui/localization.dart';
import 'api.dart';
import 'controller.dart';
import 'models.dart';
import 'operator.dart';
import 'platform.dart';
import 'production.dart';

/// An isolated, in-memory rehearsal kiosk. It never opens a socket, uses native
/// discovery, writes a real pairing, or exports a home-screen widget.
TimerController createDemoController({
  OperatorSettings? settings,
  PlanPreview? plan,
}) {
  final api = _DemoApi(plan, ServiceTimerStrings(settings?.language ?? 'en'));
  return TimerController(
    api,
    _DemoDevice(api.kiosk),
    operatorSettings: settings,
    demoMode: true,
    rehearsalMode: plan != null,
  );
}

class _DemoDevice implements DevicePlatform {
  _DemoDevice(this.kiosk)
    : records = [
        SavedKiosk(
          id: kiosk.id,
          name: kiosk.name,
          address: kiosk.address,
          cookie: 'demo',
        ),
      ];
  final Kiosk kiosk;
  final _events = StreamController<Json>.broadcast();
  List<SavedKiosk> records;
  @override
  Stream<Json> get discoveries => _events.stream;
  @override
  Future<void> startDiscovery() async {
    _events.add({'name': kiosk.name, 'address': kiosk.address.toString()});
  }

  @override
  Future<void> stopDiscovery() async {}
  @override
  Future<void> keepAwake(bool enabled) async {}
  @override
  Future<List<SavedKiosk>> load() async => List.of(records);
  @override
  Future<void> save(List<SavedKiosk> kiosks) async {
    records = List.of(kiosks);
  }

  @override
  Future<void> recover(List<SavedKiosk> kiosks) => save(kiosks);
  @override
  Future<Json?> loadAccount() async => const {};
  @override
  Future<void> saveAccount(Json account) async {}
}

class _DemoApi implements KioskApi {
  _DemoApi(this.plan, this.strings) {
    if (plan != null) {
      _order = plan!.items
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      _services = [
        {'id': 'rehearsal-local', 'name': plan!.name},
      ];
      _active = 'rehearsal-local';
      _paused = (_order.first['seconds'] as num).toInt() * 1000;
    }
  }
  final PlanPreview? plan;
  final ServiceTimerStrings strings;
  Json? _cue, _undo;
  bool _held = false;
  late final kiosk = Kiosk(
    name: strings.tr('Demo auditorium'),
    address: Uri.parse('https://demo.invalid'),
    der: Uint8List.fromList([83, 84, 68, 69, 77, 79]),
  );
  late List<Json> _order = [
    {'title': strings.tr('Pre-service countdown'), 'seconds': 300, 'pre': true},
    {'title': strings.tr('Welcome & prayer'), 'seconds': 120},
    {'title': strings.tr('Opening worship'), 'seconds': 480},
    {'title': strings.tr('Announcements'), 'seconds': 180},
    {'title': strings.tr('Message'), 'seconds': 1500},
    {'title': strings.tr('Closing prayer'), 'seconds': 120},
  ];
  late List<Json> _services = [
    {
      'id': 'demo-morning',
      'name': strings.tr('Sunday Worship · Morning service'),
    },
    {'id': 'demo-rehearsal', 'name': strings.tr('Wednesday Rehearsal')},
  ];
  final Stopwatch _clock = Stopwatch()..start();
  late final int _epoch = DateTime.now().millisecondsSinceEpoch;
  int get _now => _epoch + _clock.elapsedMilliseconds;
  late final List<Json> _times =
      plan?.times.map((entry) => Map<String, dynamic>.from(entry)).toList() ??
      [
        {
          'id': 'morning',
          'timeType': strings.tr('Morning service'),
          'startsAt': DateTime.fromMillisecondsSinceEpoch(_now + 600000)
              .toIso8601String(),
        },
        {
          'id': 'evening',
          'timeType': strings.tr('Evening service'),
          'startsAt': DateTime.fromMillisecondsSinceEpoch(_now + 3600000)
              .toIso8601String(),
        },
      ];
  bool _authenticated = true, _configured = true, _showNext = true;
  int _revision = 0, _index = 0, _paused = 300000, _warning = 60;
  int? _deadline;
  String? _schedule;
  String? _active = 'demo-morning';
  List<int> _starts = [];

  int get _remaining => _deadline == null ? _paused : _deadline! - _now;
  String get _name =>
      _services.where((value) => value['id'] == _active).firstOrNull?['name']
          as String? ??
      '';
  void _tick() {
    if (_schedule == null || _starts.isEmpty) return;
    var index = -1;
    for (var i = 0; i < _starts.length; i++) {
      if (_starts[i] <= _now) index = i;
    }
    _index = index;
    _deadline = index < 0
        ? _starts.first
        : _starts[index] + (_order[index]['seconds'] as int) * 1000;
  }

  Json _snapshot() {
    _tick();
    return {
      'revision': 'demo-$_revision',
      'name': _name,
      'items': _active == null ? [] : _order,
      'index': _active == null ? -1 : _index,
      'remaining': _active == null ? 0 : _remaining,
      'deadline': _deadline,
      'now': _now,
      'warning': _warning,
      'showNext': _showNext,
      'connected': true,
      'schedule': _schedule,
      'times': _times,
      'starts': _starts,
      if (plan != null) 'capabilities': {'productionSuite': 1},
      'hold': _held ? {'by': strings.tr('Rehearsal'), 'at': _now} : null,
      'cue': _cue,
      'canUndo': _undo != null && !_held,
    };
  }

  void _manual() {
    _schedule = null;
    _starts = [];
  }

  void _load(String id) {
    if (!_services.any((entry) => entry['id'] == id)) {
      throw const ApiException(404, 'Service unavailable.');
    }
    _active = id;
    _index = 0;
    _paused = (_order.first['seconds'] as int) * 1000;
    _deadline = null;
    _held = false;
    _undo = null;
    _cue = null;
    _manual();
  }

  void _action(Json body) {
    _tick();
    if (body['revision'] != 'demo-$_revision' ||
        body['indexAtClick'] != (_active == null ? -1 : _index)) {
      throw const ApiException(
        409,
        'The timer changed. Review the current item and try again.',
      );
    }
    final remaining = _remaining;
    final action = body['action'];
    if (_held &&
        ![
          'releaseHold',
          'cue',
          'clearCue',
          'settings',
          'display',
        ].contains(action)) {
      throw const ApiException(409, 'Emergency hold is active.');
    }
    if (!['undo', 'hold', 'releaseHold', 'display', 'load'].contains(action)) {
      _undo = {
        'index': _index,
        'paused': _paused,
        'deadline': _deadline,
        'schedule': _schedule,
        'starts': List<int>.of(_starts),
        'cue': _cue,
        'warning': _warning,
        'showNext': _showNext,
      };
    }
    switch (action) {
      case 'load':
        _load(body['id'] as String);
      case 'start':
        _deadline ??= _now + remaining;
      case 'pause':
        _manual();
        _paused = remaining;
        _deadline = null;
      case 'reset':
        if (_index >= 0) {
          _manual();
          _paused = (_order[_index]['seconds'] as int) * 1000;
          _deadline = null;
        }
      case 'jump':
        final index = body['index'] as int;
        if (index < 0 || index >= _order.length) {
          throw const ApiException(400, 'Invalid item.');
        }
        _manual();
        _index = index;
        _paused = (_order[index]['seconds'] as int) * 1000;
        if (_deadline != null) _deadline = _now + _paused;
      case 'adjust':
        final seconds = body['seconds'] as int;
        if (seconds == 0 || seconds.abs() > 86400) {
          throw const ApiException(400, 'Invalid adjustment.');
        }
        _manual();
        if (_deadline == null) {
          _paused += seconds * 1000;
        } else {
          _deadline = _deadline! + seconds * 1000;
        }
      case 'duration':
        final seconds = body['seconds'] as int;
        if (seconds < 0 || seconds > 86400) {
          throw const ApiException(400, 'Invalid duration.');
        }
        _manual();
        _paused = seconds * 1000;
        if (_deadline != null) _deadline = _now + _paused;
      case 'hold':
        _manual();
        _paused = remaining;
        _deadline = null;
        _held = true;
        _undo = null;
      case 'releaseHold':
        _held = false;
        _undo = null;
      case 'cue':
        final text = (body['text'] as String? ?? '').trim();
        if (text.isEmpty || text.runes.length > 180) {
          throw const ApiException(400, 'Enter a stage cue.');
        }
        _cue = {'text': text, 'by': strings.tr('Rehearsal'), 'at': _now};
      case 'clearCue':
        _cue = null;
      case 'undo':
        final undo = _undo;
        if (undo == null) {
          throw const ApiException(400, 'No timer action to undo.');
        }
        _index = undo['index'] as int;
        _paused = undo['paused'] as int;
        _deadline = undo['deadline'] as int?;
        _schedule = undo['schedule'] as String?;
        _starts = List<int>.from(undo['starts'] as List);
        _cue = undo['cue'] as Json?;
        _warning = undo['warning'] as int;
        _showNext = undo['showNext'] as bool;
        _undo = null;
      case 'settings':
        _warning = body['seconds'] as int;
        _showNext = body['showNext'] == true;
      case 'schedule':
        final time = _times.firstWhere(
          (entry) => entry['id'] == body['timeId'],
        );
        _schedule = time['id'] as String;
        var cursor =
            DateTime.parse(time['startsAt'] as String).millisecondsSinceEpoch -
            _order
                .where((item) => item['pre'] == true)
                .fold<int>(
                  0,
                  (total, item) =>
                      total + (item['seconds'] as num).toInt() * 1000,
                );
        _starts = [
          for (final item in _order)
            (() {
              final start = cursor;
              cursor += (item['seconds'] as int) * 1000;
              return start;
            })(),
        ];
        _tick();
      case 'display':
        break;
      default:
        throw const ApiException(400, 'Unsupported demo action.');
    }
    _revision++;
  }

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
    if (target.id != kiosk.id) {
      throw const ApiException(404, 'Demo kiosk unavailable.');
    }
    switch (path) {
      case 'auth/status':
        return ApiResult({
          'authenticated': _authenticated,
          'setupRequired': !_configured,
        }, null);
      case 'auth/login' || 'auth/setup':
        _authenticated = true;
        _configured = true;
        return const ApiResult({}, 'demo');
      case 'auth/logout':
        _authenticated = false;
        _configured = false;
        return const ApiResult({}, null);
      case 'pairing/start':
        return const ApiResult({
          'id': 'demo-pair',
          'nonce': 'c2VydmljZS10aW1lci1kZW1v',
          'ttl': 30000,
        }, null);
      case 'pairing/reveal' || 'pairing/finish':
        return const ApiResult({}, null);
    }
    if (!_authenticated) {
      throw const ApiException(401, 'Sign in to the demo kiosk.');
    }
    switch (path) {
      case 'state':
        return ApiResult({'services': List.of(_services)}, null);
      case 'timer':
        if (body != null) _action(body);
        return ApiResult(_snapshot(), null);
      case 'deselect':
        _active = null;
        _index = -1;
        _paused = 0;
        _deadline = null;
        _manual();
        _revision++;
        return const ApiResult({}, null);
      case 'pco/plans':
        Json plan(String id, String description, int days) => {
          'id': id,
          'shortDates': description,
          'sortDate': DateTime.fromMillisecondsSinceEpoch(_now)
              .add(Duration(days: days))
              .toIso8601String(),
          'existing': _services.any((entry) => entry['id'] == id),
        };
        return ApiResult({
          'groups': [
            {
              'serviceTypes': [
                {
                  'name': strings.tr('Sunday Worship'),
                  'plans': [
                    plan('demo-evening', strings.tr('Evening service'), 1),
                    plan('demo-next-week', strings.tr('Next Sunday'), 7),
                  ],
                },
                {
                  'name': strings.tr('Youth & Community'),
                  'plans': [
                    plan('demo-youth', strings.tr('Youth gathering'), 3),
                    plan('demo-prayer', strings.tr('Prayer night'), 5),
                  ],
                },
              ],
            },
          ],
        }, null);
      case 'pco/import':
        final names = {
          'demo-evening': strings.tr('Sunday Worship · Evening service'),
          'demo-next-week': strings.tr('Sunday Worship · Next Sunday'),
          'demo-youth': strings.tr('Youth gathering'),
          'demo-prayer': strings.tr('Prayer night'),
        };
        for (final id in body?['planIds'] as List? ?? []) {
          if (names.containsKey(id) &&
              !_services.any((entry) => entry['id'] == id)) {
            _services.add({'id': id, 'name': names[id]});
          }
        }
        return const ApiResult({}, null);
      default:
        throw const ApiException(404, 'Unsupported demo request.');
    }
  }
}
