'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startFixtureKiosk } = require('../tools/fixture-kiosk');

async function setup(t) {
  const kiosk = await startFixtureKiosk();
  t.after(() => kiosk.close());
  async function get(route, options) {
    const response = await fetch(`${kiosk.base}/api/${route}`, options);
    const json = await response.json();
    assert.ok(response.ok, `${route}: ${json.error}`);
    return json;
  }
  const post = (route, body = {}) => get(route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  await post('auth/setup', { username: 'Synthetic', password: require('node:crypto').randomUUID() });
  return { get, post, async connect() {
    const { url } = await post('pco/oauth/start');
    await post('pco/oauth/finish', { code: 'synthetic', state: new URL(url).searchParams.get('state') });
    return (await get('pco/plans')).groups;
  } };
}

// The same steps as tools/check-tvos.js, which needs an Apple TV simulator.
test('the synthetic kiosk signs in, loads a plan and runs the timer over its own ports', async t => {
  const { get, post, connect } = await setup(t);
  const { code, fingerprint } = await post('displays/enroll', { name: 'Main auditorium' });
  assert.ok(code);
  assert.match(fingerprint.replace(/[^0-9a-f]/gi, ''), /^[0-9a-f]{64}$/i);
  assert.equal((await get('display')).view.screen, 'signin');
  const groups = await connect();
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

test('every advertised fixture plan can be previewed, loaded and followed from the local operator window', async t => {
  const before = Date.now();
  const { get, post, connect } = await setup(t);
  const groups = await connect();
  const plans = groups.flatMap(group => group.serviceTypes.flatMap(type => type.plans));
  const { created } = await post('pco/import', { planIds: plans.map(plan => plan.id) });
  assert.equal(created.length, 4);
  const previews = await Promise.all(created.map(({ id }) => get('timer/plan?id=' + id)));
  assert.equal(new Set(previews.map(plan => plan.items[0].title)).size, created.length);
  let timer = await get('timer');
  for (const plan of previews) {
    const published = plans.find(p => p.id === plan.serviceId);
    const start = plan.times.find(time => time.timeType === 'service');
    assert.equal(start.startsAt, published.sortDate);
    assert.ok(Date.parse(start.startsAt) >= before);
    timer = await post('timer', { action: 'load', revision: timer.revision, id: plan.id, planHash: plan.planHash });
    assert.equal(timer.deadline, null);
    timer = await post('timer', { action: 'schedule', revision: timer.revision, timeId: start.id });
    assert.equal(timer.schedule, start.id);
    assert.equal((await get('display')).deadline, timer.deadline);
  }
  assert.equal((await get('timer/history')).runs.length, created.length - 1);
});
