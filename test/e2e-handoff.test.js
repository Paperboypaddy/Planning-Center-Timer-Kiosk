'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { tvFixture, tvPhone } = require('./helpers/tv-fixture');

async function rehearsal() {
  const { boot, person } = tvFixture();
  const host = boot();
  const display = () => JSON.parse(host.serviceTimerDisplay('["https://192.0.2.4:8443"]'));
  const lead = tvPhone(host), stage = tvPhone(host, '192.0.2.11');
  const setupToken = new URL(display().locator).searchParams.get('setupToken');
  assert.equal((await lead('auth/setup', { username: 'Lead', password: 'synthetic-password', setupToken })).status, 200);
  async function authorize(client, route) {
    const { data } = await client(route + '/start', {});
    const state = new URL(data.url).searchParams.get('state');
    const reply = await client(route + '/finish', { code: 'synthetic-code', state });
    assert.equal(reply.status, 200);
    return reply.data;
  }
  assert.equal((await authorize(lead, 'pco/oauth')).connected, true);
  Object.assign(person, { sub: '502', name: 'Stage' });
  assert.equal((await authorize(stage, 'auth/planning-center')).account.role, 'operator');
  const { data } = await stage('pco/import', { planIds: ['12'] });
  const load = { action: 'load', id: data.created[0].id };
  return { host, boot, display, lead, stage, load };
}

// Delay just this request's items. The second operator can do anything,
// including loading the same plan, without a real network or a wall-clock race.
async function duringLoad(host, start, intervene) {
  const fetch = host.fetch;
  let requested, release;
  const started = new Promise(resolve => { requested = resolve; });
  const ready = new Promise(resolve => { release = resolve; });
  host.fetch = async (url, options) => {
    if (new URL(url).pathname.endsWith('/items')) {
      host.fetch = fetch;
      requested();
      await ready;
    }
    return fetch(url, options);
  };
  const pending = start();
  try {
    await Promise.race([started, pending.then(() => assert.fail('Load finished before reading items'))]);
    await intervene();
  } finally {
    host.fetch = fetch;
    release();
  }
  assert.equal((await pending).status, 409);
}

test('clear screens cancels a slow first load without creating a run', async () => {
  const { host, display, lead, stage, load } = await rehearsal();
  const { revision } = (await stage('timer')).data;
  await duringLoad(host, () => stage('timer', { ...load, revision }), async () => {
    assert.equal((await lead('deselect', { revision })).status, 200);
  });
  assert.equal(display().view.screen, 'ready');
  assert.notEqual((await stage('timer')).data.revision, revision);
  assert.deepEqual((await lead('timer/history')).data, { runs: [], active: null });
  assert.deepEqual((await lead('timer/events')).data.events, []);

  // Both phones intentionally load again. Only the first completed load wins.
  const idle = (await lead('timer')).data;
  await duringLoad(host, () => stage('timer', { ...load, revision: idle.revision }), async () => {
    assert.equal((await lead('timer', { ...load, revision: idle.revision })).status, 200);
  });
  assert.equal(display().view.title, 'Welcome');
  const events = (await stage('timer/events')).data.events;
  assert.deepEqual(events.map(e => [e.action, e.actor.username]), [['load', 'Lead']]);
  assert.deepEqual((await stage('timer/history')).data.runs, []);
});

test('two phones hand off a live service without losing a hold or resurrecting a cleared plan', async () => {
  const { host, display, lead, stage, load } = await rehearsal();
  const { revision } = (await lead('timer')).data;
  const loaded = (await lead('timer', { ...load, revision })).data;
  const running = (await stage('timer', { action: 'start', revision: loaded.revision })).data;
  assert.ok(running.deadline);
  const lateJump = { action: 'jump', index: 1, revision: running.revision };
  await duringLoad(host, () => stage('timer', { ...load, revision: running.revision }), async () => {
    const hold = await lead('timer', { action: 'hold', revision: running.revision });
    assert.equal(hold.status, 200);
    assert.equal((await stage('timer', lateJump)).status, 409);
    assert.equal((await stage('timer', { action: 'cue', text: 'Wait for stage', revision: hold.data.revision })).status, 200);
  });
  assert.equal(display().hold, true);
  assert.equal(display().view.cue, 'Wait for stage');
  const held = (await lead('timer')).data;
  assert.equal(held.hold.by, 'Lead');
  assert.equal(held.cue.by, 'Stage');
  const released = (await stage('timer', { action: 'releaseHold', revision: held.revision })).data;
  assert.equal(released.deadline, null);
  assert.equal((await lead('deselect', { revision: running.revision })).status, 409);
  await duringLoad(host, () => stage('timer', { ...load, revision: released.revision }), async () => {
    assert.equal((await lead('deselect', { revision: released.revision })).status, 200);
  });
  assert.equal(display().view.screen, 'ready');
  const { active, runs } = (await stage('timer/history')).data;
  assert.equal(active, null);
  assert.deepEqual(runs.map(run => run.reason), ['deselect']);
  const events = (await lead('timer/events')).data.events;
  assert.deepEqual(events.map(e => e.action), ['deselect', 'releaseHold', 'cue', 'hold', 'start', 'load']);
  assert.ok(events.every(e => e.runId === runs[0].id));
});

test('a scheduled boundary invalidates an old pause even when the revision has not changed', async () => {
  const { host, display, lead, stage, load } = await rehearsal();
  const { revision } = (await lead('timer')).data;
  const loaded = (await lead('timer', { ...load, revision })).data;
  const [time] = loaded.times;
  let now = Date.parse(time.startsAt) + 59999;
  vm.runInContext('Date', host).now = () => now;
  const following = (await lead('timer', { action: 'schedule', timeId: time.id, revision: loaded.revision })).data;
  assert.equal(following.index, 0);
  const pause = { action: 'pause', revision: following.revision, indexAtClick: following.index };
  now += 1;
  assert.equal(display().view.title, 'Message');
  assert.equal((await stage('timer', pause)).status, 409);
  const current = (await stage('timer')).data;
  assert.equal(current.revision, following.revision);
  assert.equal(current.index, 1);
  const paused = await stage('timer', { ...pause, indexAtClick: current.index });
  assert.equal(paused.status, 200);
  assert.equal(paused.data.remaining, 300000);
  assert.equal(display().view.message, 'Paused');
  assert.equal((await lead('timer')).data.lastAction.actor.username, 'Stage');
});

test('an interrupted save leaves the last confirmed item for the next operator after restart', async () => {
  const { host, boot, lead, stage, load, display } = await rehearsal();
  const { revision } = (await stage('timer')).data;
  const loaded = (await stage('timer', { ...load, revision })).data;
  const jump = { action: 'jump', index: 1, revision: loaded.revision };
  const call = host.TVNative.call;
  // Interrupt after the temporary file was written but before it replaces the live one.
  host.TVNative.call = (method, raw) =>
    method === 'rename' && JSON.parse(raw).to === 'host.timer.json' ? '{"ok":false}' : call(method, raw);
  assert.equal((await lead('timer', jump)).status, 502);
  assert.equal(display().view.title, 'Welcome');
  assert.equal((await stage('timer')).data.revision, loaded.revision);

  const restarted = boot();
  const phone = tvPhone(restarted);
  assert.equal((await phone('auth/login', { username: 'Lead', password: 'synthetic-password' })).status, 200);
  const recovered = (await phone('timer')).data;
  assert.equal(recovered.revision, loaded.revision);
  assert.equal(recovered.index, 0);
  const retry = await phone('timer', jump);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.index, 1);
  assert.equal((await phone('timer', jump)).status, 409);
  const events = (await phone('timer/events')).data.events;
  assert.deepEqual(events.map(e => [e.action, e.actor.username]), [['jump', 'Lead'], ['load', 'Stage']]);
});
