import 'dart:async';
import 'dart:typed_data';

import 'api.dart';
import 'controller.dart';
import 'models.dart';
import 'operator.dart';
import 'platform.dart';

/// An isolated, in-memory rehearsal kiosk. It never opens a socket, uses native
/// discovery, writes a real pairing, or exports a home-screen widget.
TimerController createDemoController({OperatorSettings? settings}) {
  final api = _DemoApi();
  return TimerController(
    api,
    _DemoDevice(api.kiosk),
    operatorSettings: settings,
    demoMode: true,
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
}

class _DemoApi implements KioskApi {
  final kiosk = Kiosk(
    name: 'Demo auditorium',
    address: Uri.parse('https://demo.invalid'),
    der: Uint8List.fromList([83, 84, 68, 69, 77, 79]),
  );
  final List<Json> _order = [
    {'title': 'Pre-service countdown', 'seconds': 300, 'pre': true},
    {'title': 'Welcome & prayer', 'seconds': 120},
    {'title': 'Opening worship', 'seconds': 480},
    {'title': 'Announcements', 'seconds': 180},
    {'title': 'Message', 'seconds': 1500},
    {'title': 'Closing prayer', 'seconds': 120},
  ];
  final List<Json> _services = [
    {'id': 'demo-morning', 'name': 'Sunday Worship · Morning service'},
    {'id': 'demo-rehearsal', 'name': 'Wednesday Rehearsal'},
  ];
  final Stopwatch _clock = Stopwatch()..start();
  late final int _epoch = DateTime.now().millisecondsSinceEpoch;
  int get _now => _epoch + _clock.elapsedMilliseconds;
  late final List<Json> _times = [
    {
      'id': 'morning',
      'timeType': 'Morning service',
      'startsAt': DateTime.fromMillisecondsSinceEpoch(_now + 600000)
          .toIso8601String(),
    },
    {
      'id': 'evening',
      'timeType': 'Evening service',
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
    switch (body['action']) {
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
        if (![15, 30, 60, 120, 300].contains(seconds.abs())) {
          throw const ApiException(400, 'Invalid adjustment.');
        }
        _manual();
        if (_deadline == null) {
          _paused += seconds * 1000;
        } else {
          _deadline = _deadline! + seconds * 1000;
        }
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
            (_order.first['seconds'] as int) * 1000;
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
      case 'pairing/finish':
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
                  'name': 'Sunday Worship',
                  'plans': [
                    plan('demo-evening', 'Evening service', 1),
                    plan('demo-next-week', 'Next Sunday', 7),
                  ],
                },
                {
                  'name': 'Youth & Community',
                  'plans': [
                    plan('demo-youth', 'Youth gathering', 3),
                    plan('demo-prayer', 'Prayer night', 5),
                  ],
                },
              ],
            },
          ],
        }, null);
      case 'pco/import':
        const names = {
          'demo-evening': 'Sunday Worship · Evening service',
          'demo-next-week': 'Sunday Worship · Next Sunday',
          'demo-youth': 'Youth gathering',
          'demo-prayer': 'Prayer night',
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
