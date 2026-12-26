import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/models.dart';

void main() {
  test('manual endpoint accepts HTTPS and rejects injected paths, user info and cleartext', () {
    expect(
      kioskAddress('kiosk.local:8443').toString(),
      'https://kiosk.local:8443',
    );
    expect(kioskAddress('[::1]:443').host, '::1');
    for (final text in [
      'http://kiosk.local',
      'https://user@kiosk.local',
      'kiosk.local/api',
      'kiosk.local?foo=bar',
    ]) {
      expect(() => kioskAddress(text), throwsFormatException);
    }
  });
  test('emoji algorithm is deterministic, matches server order and uses unique symbols', () {
    final actual = pairingSymbols([1, 2, 3], 'AQID');
    expect(actual, '⏰ 🚜 🚗 🌲 🍉');
    expect(actual.split(' ').length, 5);
    expect(actual.split(' ').toSet().length, 5);
    expect(actual, pairingSymbols([1, 2, 3], 'AQID'));
    expect(actual, isNot(pairingSymbols([1, 2, 4], 'AQID')));
  });
  test(
    'a countdown includes the time the phone slept, whatever its clock does',
    () {
      TimerSnapshot received(Duration ago) => TimerSnapshot({
        'now': 10000,
        'deadline': 610000,
      }, receivedAt: DateTime.now().subtract(ago));
      expect(
        received(const Duration(minutes: 5)).remaining(),
        inInclusiveRange(299000, 300000),
      );
      // Setting the clock back must not add time.
      expect(
        received(const Duration(hours: -1)).remaining(),
        inInclusiveRange(599000, 600000),
      );
    },
  );
  test('timer uses elapsed time and includes revision/index with commands', () {
    final snapshot = TimerSnapshot({
      'now': 10000,
      'deadline': 15000,
      'revision': 'abc',
      'index': 1,
      'schedule': 's',
      'showNext': true,
      'items': [
        {'title': 'Intro', 'seconds': 60},
        {'title': 'Song', 'seconds': 60},
        {'title': 'Untimed', 'seconds': 0},
        {'title': 'Message', 'seconds': 120},
      ],
    });
    expect(snapshot.remaining(2000), 3000);
    expect(snapshot.remaining(7000), -2000);
    expect(snapshot.title, 'Song');
    expect(snapshot.nextTitle, 'Message');
    expect(snapshot.command('jump', {'index': 3}), {
      'action': 'jump',
      'revision': 'abc',
      'indexAtClick': 1,
      'index': 3,
    });
    expect(formatDuration(-3661), '+1:01:01');
  });
}
