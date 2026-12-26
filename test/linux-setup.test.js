'use strict';

// First run, accounts and Planning Center sign-in on the bundled Linux host.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startMockPco } = require('./helpers/mock-pco');
const { createKiosk, setupToken } = require('./helpers/kiosk');

const owner = { username: 'owner', password: 'synthetic-password' };
const existing = password => ({ admin: { username: 'admin', passwordHash: bcrypt.hashSync(password, 4) } });

test('a new kiosk: phone code, sign-in, plans, timer, restart, token rotation and disconnect', async t => {
  const mock = await startMockPco({ requiredAuth: 'fixture-bearer' });
  t.after(() => mock.close());
  let clock = Date.now();
  const fixture = createKiosk({ pcoBase: `http://127.0.0.1:${mock.port}/services/v2`, accessToken: 'fixture-bearer', now: () => clock });
  let kiosk = fixture.boot();
  let phone = kiosk.phone();
  const scan = () => new URL(kiosk.display().locator).searchParams;

  assert.equal((await phone('auth/status')).data.setupTokenRequired, true);
  assert.equal((await phone('state')).status, 401);
  assert.equal((await phone('display')).status, 404, 'the kiosk screen is not on the network');
  const expired = scan().get('setupToken');
  assert.equal((await phone('auth/setup', owner)).status, 403);
  clock += 181000;
  assert.equal((await phone('auth/setup', { ...owner, setupToken: expired })).status, 403);
  const qr = scan();
  assert.equal(qr.get('id'), fixture.fingerprint);
  const claim = { ...owner, setupToken: qr.get('setupToken') };
  assert.notEqual(claim.setupToken, expired);
  assert.equal((await phone('auth/setup', claim)).data.authenticated, true);
  assert.equal((await phone('auth/setup', claim)).status, 409);
  assert.equal(scan().has('setupToken'), false);

  const auth = new URL((await phone('pco/oauth/start', {})).data.url).searchParams;
  assert.equal(auth.get('code_challenge_method'), 'S256');
  assert.equal(auth.get('redirect_uri'), 'http://127.0.0.1:3001/api/pco/oauth/callback');
  assert.equal((await phone('pco/oauth/finish', { code: 'sample', state: 'wrong' })).status, 400);
  const finish = { code: 'sample', state: auth.get('state') };
  const connected = await phone('pco/oauth/finish', finish);
  assert.deepEqual([connected.data.connected, connected.data.organization], [true, 'Example Church']);
  assert.equal((await phone('pco/oauth/finish', finish)).status, 400);
  const { form } = fixture.tokenRequests[0];
  assert.equal(form.code, 'sample');
  assert.equal(form.client_secret, undefined);
  assert.equal(crypto.createHash('sha256').update(form.code_verifier).digest('base64url'), auth.get('code_challenge'));

  const id = (await phone('pco/import', { planIds: ['90197325'] })).data.created[0].id;
  const { planHash } = (await phone('timer/plan', { id })).data;
  const { revision } = (await phone('timer')).data;
  const loaded = (await phone('timer', { action: 'load', id, planHash, revision })).data;
  assert.equal((await phone('timer', { action: 'start', revision: loaded.revision, indexAtClick: loaded.index })).status, 200);
  assert.doesNotMatch(JSON.stringify(fixture.config()), /fixture-bearer|synthetic-refresh|setupToken/);

  kiosk = fixture.boot();
  phone = kiosk.phone();
  assert.equal((await phone('auth/login', owner)).status, 200);
  assert.equal((await phone('pco/status')).data.connected, true);
  clock += 3600000;
  const plans = await Promise.all([phone('pco/plans'), phone('pco/plans')]);
  assert.ok(plans.every(reply => reply.status === 200));
  assert.equal(fixture.tokenRequests.length, 2, 'two requests share one refresh');
  assert.equal(fixture.tokenRequests[1].form.refresh_token, 'synthetic-refresh-1');
  const saved = fixture.storage.get('host.oauth').refreshToken;
  assert.equal(saved, 'synthetic-refresh-2');
  assert.equal((await phone('pco/oauth/disconnect', {})).data.connected, false);
  assert.deepEqual(fixture.tokenRequests[2], { path: '/oauth/revoke', form: { client_id: auth.get('client_id'), token: saved } });
  assert.equal(fixture.storage.has('host.oauth'), false);
  assert.equal((await phone('timer')).status, 200);
});

test('a kiosk can be set up and signed in without a phone', async () => {
  const fixture = createKiosk({ config: { pco: { apiKey: 'old-key' } } });
  const kiosk = fixture.boot();
  assert.equal(kiosk.display([]).view.message, 'Sign in to Planning Center on this computer.');
  assert.equal(kiosk.display().view.screen, 'setup');
  assert.equal((await kiosk.local('auth/setup', { ...owner, password: 'short' })).status, 400);
  assert.equal((await kiosk.local('auth/setup', owner)).status, 200);
  assert.equal((await kiosk.local('auth/setup', owner)).status, 409);
  assert.equal(kiosk.display().view.screen, 'signin');
  assert.equal((await kiosk.local('pco/status')).data.legacyKey, true);

  const state = new URL((await kiosk.local('pco/oauth/start', {})).data.url).searchParams.get('state');
  const phone = kiosk.phone();
  await phone('auth/login', owner);
  assert.equal((await phone('pco/oauth/finish', { code: 'x', state })).status, 400, 'only the window that started it can finish');
  assert.equal((await kiosk.local('pco/oauth/finish', { code: 'x', state })).data.connected, true);
  const ready = kiosk.display();
  assert.deepEqual([ready.view.screen, ready.organization], ['ready', 'Example Church']);
  assert.doesNotMatch(JSON.stringify(fixture.config()), /old-key|synthetic-access|synthetic-refresh/);

  const restarted = (await phone('pco/oauth/start', {})).data.url;
  assert.equal((await kiosk.local('pco/oauth/finish', { code: 'x', state: new URL(restarted).searchParams.get('state') })).status, 400);
});

test('accounts from an older kiosk sign in, and wrong passwords lock out one address', async () => {
  const kiosk = createKiosk({ config: existing('mypassword1') }).boot();
  const phone = kiosk.phone('192.0.2.50');
  assert.deepEqual((await phone('auth/status')).data, { authenticated: false, planningCenter: false, setupRequired: false });
  assert.equal((await phone('auth/login', { username: 'admin', password: 'mypassword1' })).status, 200);
  assert.equal((await phone('auth/status')).data.authenticated, true);
  await phone('auth/logout', {});
  assert.equal((await phone('auth/status')).data.authenticated, false);
  // Nothing in a request makes it local.
  for (const headers of [{ 'x-forwarded-for': '127.0.0.1' }, { host: '127.0.0.1:3001' }]) assert.equal((await phone('state', undefined, { headers })).status, 401);
  assert.equal((await phone('auth/login', { username: 'admin', password: 'mypassword1' }, { headers: { origin: 'https://example.com' } })).status, 403);

  for (let i = 0; i < 5; i += 1) assert.equal((await phone('auth/login', { username: 'admin', password: 'wrong' })).status, 401);
  assert.equal((await phone('auth/login', { username: 'admin', password: 'mypassword1' })).status, 429);
  assert.equal((await kiosk.phone('192.0.2.99')('auth/login', { username: 'admin', password: 'mypassword1' })).status, 200);
});

test('guesses sent at the same time count one by one', async () => {
  const phone = createKiosk({ config: existing('mypassword1') }).boot().phone('192.0.2.51');
  const guesses = await Promise.all(Array.from({ length: 12 }, () => phone('auth/login', { username: 'admin', password: 'wrong' })));
  assert.deepEqual(guesses.map(({ status }) => status).sort(), [...Array(5).fill(401), ...Array(7).fill(429)]);
});

test('the administrator can change their password with the current one', async () => {
  const fixture = createKiosk({ config: existing('oldpass123') });
  const kiosk = fixture.boot();
  const phone = kiosk.phone(), other = kiosk.phone();
  for (const client of [phone, other]) await client('auth/login', { username: 'admin', password: 'oldpass123' });
  const change = (client, currentPassword, newPassword) => client('operators/password', { currentPassword, newPassword });
  assert.equal((await change(kiosk.local, 'wrong', 'newpass123')).status, 403);
  assert.equal((await change(phone, 'oldpass123', 'short')).status, 400);
  assert.equal((await change(phone, 'oldpass123', 'newpass123')).status, 200);
  assert.ok(bcrypt.compareSync('newpass123', fixture.config().admin.passwordHash));
  assert.equal((await phone('state')).status, 200, 'this phone stays signed in');
  assert.equal((await other('state')).status, 401);
});

test('a kiosk without its own screen counts the TVs that follow it', async () => {
  let clock = Date.now();
  const kiosk = createKiosk({ device: { headless: true }, now: () => clock }).boot();
  await kiosk.local('auth/setup', owner);
  assert.equal((await kiosk.local('health')).data.kiosk.connected, false);
  const { code, address } = (await kiosk.local('displays/enroll', { name: 'Lobby' })).data;
  assert.equal(address, 'https://192.0.2.4:8443');
  const tv = kiosk.phone();
  const { token } = (await tv('tv-display/enroll', { code })).data;
  const { status, data } = await tv('tv-display/snapshot', undefined, { headers: { authorization: 'Bearer ' + token } });
  assert.deepEqual([status, data.offline, data.view.title, data.view.qr], [200, false, 'Sign in to Planning Center', 'large']);
  assert.ok(data.qr.rows.length >= 21, 'its only screens show the code for phones');
  assert.equal((await kiosk.local('health')).data.kiosk.connected, true);
  clock += 11000;
  assert.equal((await kiosk.local('state')).data.kiosk.connected, false);
  assert.equal((await createKiosk().boot().local('health')).data.kiosk.connected, true);
});

test('setup codes and pairing symbols stay on the kiosk screen', async () => {
  const kiosk = createKiosk().boot();
  const phone = kiosk.phone();
  await phone('auth/setup', { ...owner, setupToken: setupToken(kiosk) });
  const nonce = Buffer.alloc(32, 3).toString('base64');
  const commit = require('node:crypto').createHash('sha256').update(nonce).digest('base64url');
  const { data } = await phone('pairing/start', { commit });
  await phone('pairing/reveal', { id: data.id, nonce });
  assert.equal(kiosk.display().symbols.split(' ').length, 5);
  for (const route of ['state', 'health', 'timer', 'pco/status']) {
    const { status, data } = await phone(route);
    assert.equal(status, 200);
    for (const key of ['locator', 'symbols']) assert.equal(key in data, false);
  }
});
