'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

const control = async client => (await client('timer')).data.control;
async function change(client, action, status = 200, state) {
  const { revision } = state || await control(client);
  const result = await client('timer/control', { revision, action });
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
}

async function fixture(t) {
  let time = Date.now(), ticks = 0;
  const pco = await startMockPco();
  t.after(() => pco.close());
  const kiosk = createKiosk({ now: () => time, elapsedMs: () => ticks, pcoBase: 'http://127.0.0.1:' + pco.port + '/services/v2',
    cueHttp() {}, config: { pco: { apiKey: 'synthetic' },
      services: [{ id: 'a', name: 'Morning', serviceTypeId: '10', serviceId: '90197325' }] } });
  const { local, phone } = kiosk.boot();
  const password = 'example-only';
  assert.equal((await local('auth/setup', { username: 'admin', password })).status, 200);
  for (const role of ['operator', 'viewer']) {
    assert.equal((await local('operators', { username: role, password, role })).status, 200);
  }
  async function login(username) {
    const client = phone();
    assert.equal((await client('auth/login', { username, password })).status, 200);
    return client;
  }
  const [first, second, viewer] = await Promise.all(['operator', 'operator', 'viewer'].map(login));
  async function command(client, action, status = 200) {
    const { revision, index } = (await client('timer')).data;
    const result = await client('timer', { revision, indexAtClick: index, action, id: 'a' });
    assert.equal(result.status, status, JSON.stringify(result.data));
    return result.data;
  }
  return { local, first, second, viewer, phone, kiosk, pco, command, advance(ms, correction = 0) { time += ms + correction; ticks += ms; } };
}

test('only an administrator chooses the policy and the default still permits shared control', async t => {
  const { local, first, second, viewer, phone, command, kiosk } = await fixture(t);
  assert.equal((await control(first)).enabled, false);
  await command(first, 'load');
  await command(second, 'start');
  assert.equal((await phone()('timer/control', {})).status, 401);
  await change(viewer, 'take', 403);
  await change(first, 'enable', 403);
  await change(first, 'take', 409);
  await change(local, 'unknown', 400);
  const enabled = await change(local, 'enable');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.holder, null);
  assert.equal(kiosk.config().singleController, true);
  await change(first, 'disable', 403);
  assert.equal((await command(second, 'pause', 409)).code, 'control_required');
  assert.equal((await second('deselect', {})).status, 409);
  await change(local, 'take');
  assert.equal((await control(local)).mine, true);
  await command(local, 'pause');
  await change(local, 'disable');
  await command(second, 'start');
  assert.equal((await control(first)).holder, null);
  assert.equal((await control(kiosk.boot().local)).enabled, false);
});

test('same login on two phones has one holder, with stale handoffs rejected and admin release', async t => {
  const { local, first, second, viewer, command } = await fixture(t);
  const free = await change(local, 'enable');
  const replies = await Promise.all([first, second].map(client =>
    client('timer/control', { action: 'take', revision: free.revision })));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const [owner, other] = replies[0].status === 200 ? [first, second] : [second, first];
  const held = await control(other);
  assert.equal(held.holder, 'operator');
  assert.equal(held.mine, false);
  assert.deepEqual(Object.keys(held).sort(), ['enabled', 'holder', 'mine', 'revision']);
  assert.deepEqual(await control(viewer), held);
  assert.equal((await command(owner, 'load')).control.mine, true);
  await change(other, 'release', 403);
  await change(local, 'take', 409);
  await change(local, 'release');
  await change(other, 'take');
  await change(local, 'release', 409, held);
  assert.equal((await command(other, 'start')).control.mine, true);
  await change(other, 'release');
  assert.equal((await control(local)).holder, null);
});

test('hold and cues off remain available, while release, test sends and deleting the active service require control', async t => {
  const { local, first, second, viewer, command } = await fixture(t);
  await change(local, 'enable');
  await change(first, 'take');
  const timer = await command(first, 'load');
  assert.equal((await local('services/remove', { id: 'a' })).status, 409);
  assert.equal((await local('cues/test', {})).data.code, 'control_required');
  assert.equal((await second('cues/enabled', { enabled: true, revision: timer.automation.revision })).status, 409);
  assert.equal((await second('cues/enabled', { enabled: false })).status, 200);
  await command(viewer, 'hold', 403);
  await command(first, 'start');
  const held = await command(second, 'hold');
  assert.ok(held.hold);
  assert.equal(held.control.mine, false);
  await command(second, 'releaseHold', 409);
  await command(first, 'releaseHold');
  await change(first, 'release');
  await change(local, 'take');
  assert.equal((await local('services/remove', { id: 'a' })).status, 200);
});

test('only holder reads renew control and logout, revocation and restart free it', async t => {
  const { local, first, second, advance, kiosk, phone } = await fixture(t);
  await change(local, 'enable');
  await change(first, 'take');
  advance(29999, 3600000);
  assert.equal((await control(first)).mine, true);
  advance(29999, -3600000);
  assert.equal((await control(second)).holder, 'operator');
  advance(1);
  assert.equal((await control(second)).holder, null);
  const admin = phone();
  assert.equal((await admin('auth/login', { username: 'admin', password: 'example-only' })).status, 200);
  await change(admin, 'take');
  assert.equal((await admin('auth/logout', {})).status, 200);
  assert.equal((await control(local)).holder, null);
  await change(first, 'take');
  await local('operators', { username: 'operator', role: 'viewer' });
  assert.equal((await control(local)).holder, null);
  await change(local, 'take');
  advance(-100);
  assert.equal((await control(local)).holder, null);
  await change(local, 'take');
  const restored = await control(kiosk.boot().local);
  assert.equal(restored.enabled, true);
  assert.equal(restored.holder, null);
});

test('a delayed load cannot replace a service after control leaves and returns', async t => {
  const { local, first, command, pco } = await fixture(t);
  await change(local, 'enable');
  await change(first, 'take');
  const [respond] = pco.server.listeners('request');
  let ready, retry;
  const arrived = new Promise(resolve => { ready = resolve; });
  pco.server.removeListener('request', respond);
  pco.server.on('request', (req, res) => {
    if (!req.url.includes('/items?')) return respond(req, res);
    retry = () => respond(req, res);
    ready();
  });
  const pending = command(first, 'load', 409);
  await arrived;
  await change(first, 'release');
  await change(first, 'take');
  retry();
  await pending;
  assert.equal((await local('timer')).data.items, undefined);
});
