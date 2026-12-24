'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { tvFixture } = require('./helpers/tv-fixture');

// Exercise the exact bundled JavaScript evaluated by the TV runtime. The
// bridge below simulates OS-backed storage and HTTPS with fixture data only.
test('portable TV runtime: QR, admin, OAuth, plan, timer and restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-host-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { boot, storage, calls } = tvFixture(dir);
  let ctx = boot();
  const display = () => JSON.parse(ctx.serviceTimerDisplay(JSON.stringify(['https://tv.local:8443'])));
  let cookie;
  async function request(method, name, body) {
    const raw = JSON.stringify({ method, path: `/api/${name}`, headers: { 'content-type': 'application/json', ...(cookie && { cookie }) }, body, peer:'fixture-phone' });
    return JSON.parse(await ctx.serviceTimerDispatch(raw));
  }
  const qr = new URL(display().locator);
  const token = qr.searchParams.get('setupToken');
  assert.equal(display().setupRequired, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  const admin = await request('POST', 'auth/setup', { username:'owner', password:'synthetic-password', setupToken: token });
  assert.equal(admin.status, 200, JSON.stringify(admin));
  cookie = admin.headers['Set-Cookie'].split(';')[0];
  assert.equal(display().setupRequired, false);
  const started = await request('POST', 'pco/oauth/start', {});
  const state = new URL(started.body.url).searchParams.get('state');
  assert.equal((await request('POST', 'pco/oauth/finish', { code:'synthetic-code', state })).body.connected, true);
  assert.equal(display().organization, 'Synthetic church');
  assert.equal((await request('GET', 'pco/status')).body.connected, true);
  assert.equal((await request('GET', 'pco/plans')).body.groups[0].serviceTypes[0].plans[0].id, '12');
  const imported = (await request('POST', 'pco/import', { planIds:['12'] })).body.created[0];
  let current = (await request('GET', 'timer')).body;
  async function command(action, extra = {}) {
    const result = await request('POST', 'timer', { action, revision:current.revision, indexAtClick:current.index, ...extra });
    assert.equal(result.status, 200, JSON.stringify(result));
    current = result.body;
  }
  await command('load', { id:imported.id });
  await command('start');
  assert.equal(display().title, 'Welcome');
  assert.equal(display().deadline, current.deadline);
  await command('jump', { index:1 });
  await command('hold');
  await command('cue', { text:'Stand by' });
  assert.equal(display().title, 'Message');
  assert.equal(display().hold, true);
  assert.equal(display().cue, 'Stand by');
  ctx = boot();
  assert.equal(display().hold, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  assert.ok(storage.get('host.oauth').refreshToken);
  assert.equal(JSON.stringify(storage.get('host.config')).includes('fixture-refresh'), false);
  assert.ok(calls.includes('/oauth/token'));
  // Production demo can be paired, controlled locally or remotely, and never
  // reads/writes the existing live host or sends a Planning Center request.
  const savedLive = JSON.stringify([...storage]);
  const previousCalls = calls.length;
  ctx = boot({ demo: true });
  cookie = undefined;
  const local = async action => JSON.parse(await ctx.serviceTimerDemoAction(action));
  assert.equal((await local('load')).status, 200);
  assert.equal(display().title, 'Welcome');
  assert.equal((await local('toggle')).status, 200);
  assert.ok(display().deadline);
  const demoToken = new URL(display().locator).searchParams.get('setupToken');
  assert.equal((await request('GET', 'timer')).status, 401);
  const demoAdmin = await request('POST', 'auth/setup', { username:'reviewer', password:'sample-only-password', setupToken: demoToken });
  assert.equal(demoAdmin.status, 200);
  cookie = demoAdmin.headers['Set-Cookie'].split(';')[0];
  const stateInfo = await request('GET', 'state');
  assert.equal(stateInfo.body.capabilities.demoHost, 1);
  assert.equal(stateInfo.body.capabilities.pcoOAuth, 0);
  assert.equal((await request('POST', 'pco/oauth/start', {})).status, 409);
  assert.equal((await request('POST', 'pco/oauth/finish', {})).status, 409);
  const samples = await request('GET', 'pco/plans');
  assert.equal(samples.body.groups[0].serviceTypes[0].plans.length, 2);
  current = (await request('GET', 'timer')).body;
  await command('jump', { index: 1 });
  assert.equal(display().title, 'Announcements');
  await command('hold');
  assert.equal(display().hold, true);
  assert.equal((await local('hold')).status, 200);
  assert.equal(display().hold, false);
  assert.equal((await local('cue')).status, 200);
  assert.equal(display().cue, 'Stage standby');
  assert.equal(JSON.stringify([...storage]), savedLive);
  assert.equal(calls.length, previousCalls);
  ctx = boot({ demo: true });
  assert.equal(display().setupRequired, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  assert.equal(JSON.stringify([...storage]), savedLive);

});

test('desktop runtime: its own window needs no session, the network still does', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-host-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { boot } = tvFixture(dir);
  const ctx = boot({ desktop: true });
  const display = () => JSON.parse(ctx.serviceTimerDisplay(JSON.stringify(['https://192.0.2.4:8443'])));
  const local = async (method, name, body) => JSON.parse(await ctx.serviceTimerDispatchLocal(JSON.stringify({ method, path: '/api/' + name, body })));
  const network = async (method, name, body, headers = {}) => JSON.parse(await ctx.serviceTimerDispatch(JSON.stringify({ method, path: '/api/' + name, body, local: true, peer: '192.0.2.9',
    headers: { 'content-type': 'application/json', ...headers } })));

  assert.equal(display().view.screen, 'setup');
  assert.equal((await local('GET', 'auth/status')).body.setupTokenRequired, undefined);
  // A request cannot claim to be the kiosk's own window.
  assert.equal((await network('GET', 'auth/status')).body.setupTokenRequired, true);
  assert.equal((await network('POST', 'auth/setup', { username: 'x', password: 'synthetic-password' })).status, 403);
  assert.equal((await network('GET', 'state')).status, 401);
  assert.equal((await local('POST', 'auth/setup', { username: 'owner', password: 'synthetic-password' })).status, 200);

  const state = new URL((await local('POST', 'pco/oauth/start', {})).body.url).searchParams.get('state');
  assert.equal((await local('POST', 'pco/oauth/finish', { code: 'synthetic-code', state })).body.connected, true);
  const service = (await local('POST', 'pco/import', { planIds: ['12'] })).body.created[0];
  const { revision } = (await local('GET', 'timer')).body;
  assert.equal((await local('POST', 'timer', { action: 'load', id: service.id, revision })).body.lastAction.actor.username, 'This kiosk');
  assert.equal((await local('GET', 'state')).body.activeServiceId, service.id);

  // Another TV can follow this kiosk with a token that only reads the screen.
  const { body: enrolled } = await local('POST', 'displays/enroll', { name: 'Lobby' });
  assert.equal(enrolled.address, 'https://192.0.2.4:8443');
  const { body: { token } } = await network('POST', 'tv-display/enroll', { code: enrolled.code });
  const bearer = { authorization: 'Bearer ' + token };
  const followed = (await network('GET', 'tv-display/snapshot', undefined, bearer)).body;
  assert.equal(followed.view.screen, 'timer');
  assert.equal(followed.locator, undefined);
  assert.equal((await network('GET', 'timer', undefined, bearer)).status, 401);
  assert.equal((await local('GET', 'displays')).body.displays[0].connected, true);

  assert.equal((await local('POST', 'services/remove', { id: service.id })).status, 200);
  assert.equal(display().view.screen, 'ready');
  assert.equal(boot().serviceTimerDispatchLocal, undefined);
});
