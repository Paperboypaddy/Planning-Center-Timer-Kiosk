'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

const hour = 3600000;

async function connectedKiosk(t) {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access' });
  t.after(() => mock.close());
  let now = Date.parse('2030-01-06T09:00:00Z');
  let refreshFailure;
  const church = { organization_name: 'Example' };
  const kiosk = createKiosk({
    now: () => now, pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2',
    people: { sample: church }, refreshReply: () => refreshFailure,
  });
  const host = kiosk.boot();
  const owner = { username: 'Director', password: 'synthetic-password' };
  const { local } = host;
  assert.equal((await local('auth/setup', owner)).status, 200);
  async function connect() {
    const { data } = await local('pco/oauth/start', {});
    const state = new URL(data.url).searchParams.get('state');
    assert.equal((await local('pco/oauth/finish', { state, code: 'sample' })).data.connected, true);
  }
  await connect();
  const { data } = await local('pco/import', { planIds: ['90197325'] });
  const id = data.created[0].id;
  return { kiosk, host, id, owner, connect, advance(ms) { now += ms; }, fail(reply) { refreshFailure = reply; } };
}

test('the first preview after months offline prompts sign-in on both screens and keeps saved plans', async t => {
  const { host, advance, id, connect } = await connectedKiosk(t);
  const { local, display } = host;
  const { code } = (await local('displays/enroll', { name: 'Lobby' })).data;
  const tv = host.phone();
  const { token } = (await tv('tv-display/enroll', { code })).data;
  const lobby = async () => (await tv('tv-display/snapshot', undefined, { headers: { authorization: 'Bearer ' + token } })).data;
  assert.equal((await lobby()).view.screen, 'ready');
  advance(90 * 24 * hour);
  assert.equal((await local('timer/plan', { id })).status, 400);
  // No settings or status request should be necessary to update the screens.
  assert.equal(display().view.screen, 'signin');
  assert.equal((await lobby()).view.screen, 'signin');
  await connect();
  assert.equal(display().view.screen, 'ready');
  assert.equal((await lobby()).view.screen, 'ready');
  assert.equal((await local('timer/plan', { id })).data.items[0].title, 'Welcome');
});

test('refresh outage, recovery and lost Planning Center connection never interrupt the loaded timer', async t => {
  const { kiosk, host, id, advance, fail, owner, connect } = await connectedKiosk(t);
  const phone = host.phone();
  assert.equal((await phone('auth/login', owner)).status, 200);
  const { revision } = (await phone('timer')).data;
  const loaded = (await phone('timer', { action: 'load', id, revision })).data;
  const running = (await phone('timer', { action: 'start', revision: loaded.revision })).data;
  advance(hour);
  fail([503, {}]);
  assert.equal((await phone('timer/plan/check')).status, 502);
  assert.equal(host.display().pcoConnected, true);
  assert.equal(host.display().deadline, running.deadline);
  fail(undefined);
  assert.equal((await phone('timer/plan/check')).data.changed, false);
  const rotated = kiosk.storage.get('host.oauth').refreshToken;

  advance(hour);
  fail([400, { error: 'invalid_grant' }]);
  const retry = { action: 'load', id, revision: running.revision };
  assert.equal((await phone('timer', retry)).status, 400);
  assert.equal(kiosk.tokenRequests.at(-1).form.refresh_token, rotated);
  assert.equal(host.display().pcoConnected, false);
  assert.equal(host.display().view.detail, '');
  assert.equal(host.display().view.screen, 'timer');
  assert.equal(host.display().deadline, running.deadline);
  assert.equal((await phone('timer')).data.revision, running.revision);
  await connect();
  assert.equal(host.display().view.detail, 'Example · Connected');
  assert.equal((await phone('timer/plan/check')).data.changed, false);
  const restarted = kiosk.boot();
  assert.equal((await restarted.local('timer')).data.deadline, running.deadline);
  assert.equal((await restarted.local('deselect', { revision: running.revision })).status, 200);
  assert.equal(restarted.display().view.screen, 'ready');
  assert.equal((await restarted.local('timer/history')).data.runs[0].actualMs, 2 * hour);
});
