// Runs without Flutter or a device. Use dart tool/check_languages.dart.
import 'package:servicetimer/ui/localization.dart';

void main() {
  void check(String actual, String expected) {
    if (actual != expected) {
      throw StateError('Expected "$expected", got "$actual"');
    }
  }

  const es = ServiceTimerStrings('es');
  const en = ServiceTimerStrings('en');
  const ko = ServiceTimerStrings('ko');
  check(ServiceTimerStrings.preferred(['de', 'es', 'en']), 'es');
  check(ServiceTimerStrings.preferred(['fr']), 'en');
  check(en.tr('Choose a kiosk'), 'Choose a kiosk');
  check(es.tr('Choose a kiosk'), 'Elige un quiosco');
  check(ko.tr('Choose a kiosk'), '키오스크 선택');
  check(es.tr('Unknown external detail'), 'Unknown external detail');
  check(es.tr('Request failed (408).'), 'Falló la solicitud (408).');
  check(
    es.tr('Planning Center API error (HTTP 502)'),
    'Error de la API de Planning Center (HTTP 502)',
  );
  check(es.tr('Unlock Service Timer'), 'Desbloquear Service Timer');
  check(
    es.phrase('Load {name}?', {'name': '{name} · Paused'}),
    '¿Cargar {name} · Paused?',
  );
  const slots = {'count': 7, 'index': 2};
  check(es.phrase('Item {index} of {count}', slots), 'Elemento 2 de 7');
  check(en.phrase('Item {index} of {count}', slots), 'Item 2 of 7');
  check(ko.phrase('Item {index} of {count}', slots), '총 7개 중 2번째');
}
