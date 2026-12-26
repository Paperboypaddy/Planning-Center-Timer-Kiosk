'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { languageOf, localizeError } = require('../server/language');
const { displayView } = require('../server/display-view');
const { tvFixture } = require('./helpers/tv-fixture');

test('language selection supports regional variants, weights, ties and English fallback', () => {
  for (const lang of ['ES', 'es-MX', 'es_419', 'fr,es-ES,en;q=0.6', 'en;q=0.1, es;q=0.9', 'es, en']) {
    assert.equal(languageOf(lang), 'es', lang);
  }
  for (const lang of [null, undefined, {}, '', 'esoteric', 'ko', 'es;q=0', 'es;q=2', 'en-GB, es']) {
    assert.equal(languageOf(lang), 'en', String(lang));
  }
});

test('Spanish covers every display label and known API refusal', () => {
  function check(catalog, keys) {
    for (const key of keys) {
      assert.ok(catalog[key]?.trim(), 'Missing Spanish for ' + key);
      assert.notEqual(catalog[key], key);
    }
  }
  const read = file => readFileSync(join(__dirname, '..', file), 'utf8');
  const view = read('server/display-view.js');
  // A hard-coded label that bypasses t() never enters the key set.
  const literal = view.replace(/^\s*\/\/.*$/gm, '').replace(/\bt\('[^']+'\)/g, '');
  const names = new Set(['Service Timer', 'Planning Center']);
  for (const [, text] of literal.matchAll(/['"`]([A-Z][^'"\n`]*)['"`]/g)) {
    assert.ok(names.has(text), 'Use t() for ' + text);
  }
  const modes = read('server/timer.js').match(/mode: view.schedule[^\n]+/)[0];
  check(require('../server/display-es.json'), [
    ...Array.from(view.matchAll(/\bt\('([^']+)'\)/g), m => m[1]),
    ...Array.from(modes.matchAll(/'([^']+)'/g), m => m[1]).filter(m => m !== 'schedule'),
  ]);
  const errors = require('../server/errors-es.json');
  for (const dir of ['server', 'tv-host', 'tv-host/linux']) {
    for (const file of readdirSync(join(__dirname, '..', dir)).filter(f => f.endsWith('.js'))) {
      const source = read(join(dir, file));
      const literals = /(?:error: |new (?:Setup|Plan)Error\(\d+, |new PcoError\(|, res, |error \|\| )'([^']+)'/g;
      check(errors, Array.from(source.matchAll(literals), m => m[1]));
    }
  }
});

test('display translates only UI, including offline setup, never plan, organization or cue text', () => {
  const options = { language: 'es-AR' };
  const view = displayView({ active: true, deadline: 1, mode: 'Full item length', name: 'Paused',
    title: 'Service starts in', cue: 'Overtime', next: 'Next', organization: 'Connected', pcoConnected: true }, options);
  assert.deepEqual(view, { screen: 'timer', eyebrow: 'Paused', title: 'Service starts in', message: 'Duración completa',
    cue: 'Overtime', next: 'Siguiente · Next', detail: 'Connected · Conectado', overtime: 'Tiempo excedido', qr: null });
  const offline = displayView({ network: { offline: true, hotspot: {}, failed: true }, locator: 'qr' }, options);
  assert.match(offline.message, /primer código.*segundo/);
  assert.match(offline.detail, /Vuelve/);
  assert.equal(offline.qr, 'large');
});

test('native bundle uses the local language and keeps each remote request independent', async () => {
  const host = tvFixture().boot({ desktop: true });
  const display = () => JSON.parse(host.serviceTimerDisplay('[]')).view;
  assert.equal(display().title, 'Set up Service Timer');
  host.TVNativeLanguage = 'es';
  assert.equal(display().title, 'Configurar Service Timer');
  const missing = JSON.stringify({ method: 'GET', path: '/api/unknown' });
  const { body } = JSON.parse(await host.serviceTimerDispatchLocal(missing));
  assert.equal(body.localizedError, 'Ruta del quiosco desconocida.');
  assert.equal(body.error, 'Unknown kiosk route.');
  const remote = async lang => JSON.parse(await host.serviceTimerDispatch(JSON.stringify({
    method: 'GET', path: '/api/state', headers: { 'accept-language': lang },
  })));
  const [es, en] = await Promise.all([remote('es'), remote('en')]);
  assert.equal(es.status, 401);
  assert.equal(es.body.localizedError, 'Primero inicia sesión.');
  assert.deepEqual(en.body, { error: es.body.error });
  const detail = error => localizeError({ body: { error } }, 'es').body.localizedError;
  assert.match(detail('Planning Center API error (HTTP 502)'), /Error.*502/);
  assert.equal(detail('Unexpected detail'), undefined);
  assert.equal(detail('constructor'), undefined);
});

test('a cached error response can be shared by English and Spanish callers', () => {
  const body = Object.freeze({ error: 'The TV did not answer.', code: 'offline' });
  const source = Object.freeze({ status: 502, body });
  assert.deepEqual(localizeError(source, 'es'), {
    status: 502, body: { ...body, localizedError: 'El televisor no respondió.' },
  });
  assert.equal(localizeError(source, 'en'), source);
  assert.equal(source.body.localizedError, undefined);
});

test('each network setup path gives the operator a translated instruction', () => {
  const states = [
    [{ joining: true }, /conectando/],
    [{ looking: true }, /red conocida/],
    [{ waiting: true }, /Buscando una red/],
    [{}, /cable Ethernet/],
    [{}, /escanea/i, 'qr'],
    [{ hotspot: {} }, /primer código.*segundo/, 'qr'],
  ];
  for (const [network, instruction, locator] of states) {
    const view = displayView({ network: { ...network, offline: true }, locator }, { language: 'es' });
    assert.equal(view.screen, 'setup');
    assert.match(view.message, instruction);
    assert.equal(view.qr, locator ? 'large' : null);
  }
});
