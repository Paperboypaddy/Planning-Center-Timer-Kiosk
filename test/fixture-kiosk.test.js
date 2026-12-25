'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startFixtureKiosk } = require('../tools/fixture-kiosk');

// The same steps as tools/check-tvos.js, which needs an Apple TV simulator.
test('the synthetic kiosk signs in, loads a plan and runs the timer over its own ports', async t => {
  const kiosk = await startFixtureKiosk();
  t.after(() => kiosk.close());
  const get = async route => (await fetch(`${kiosk.base}/api/${route}`)).json();
  const post = async (route, body = {}) => {
    const response = await fetch(`${kiosk.base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await response.json();
    assert.ok(response.ok, `${route}: ${json.error}`);
    return json;
  };
  await post('auth/setup', { username: 'Synthetic', password: require('node:crypto').randomUUID() });
  const { code, fingerprint } = await post('displays/enroll', { name: 'Main auditorium' });
  assert.ok(code);
  assert.match(fingerprint.replace(/[^0-9a-f]/gi, ''), /^[0-9a-f]{64}$/i);
  assert.equal((await get('display')).view.screen, 'signin');
  const { url } = await post('pco/oauth/start');
  await post('pco/oauth/finish', { code: 'synthetic', state: new URL(url).searchParams.get('state') });
  const { groups } = await get('pco/plans');
  await post('pco/import', { planIds: [groups[0].serviceTypes[0].plans[0].id] });
  const { services } = await get('state');
  let timer = await get('timer');
  timer = await post('timer', { action: 'load', id: services[0].id, revision: timer.revision });
  timer = await post('timer', { action: 'start', revision: timer.revision, indexAtClick: timer.index });
  timer = await post('timer', { action: 'cue', text: 'Wrap up in two minutes', revision: timer.revision, indexAtClick: timer.index });
  await post('timer', { action: 'hold', revision: timer.revision, indexAtClick: timer.index });
  const { view } = await get('display');
  assert.equal(view.screen, 'timer');
  assert.match(JSON.stringify(view), /Emergency hold/);
});
