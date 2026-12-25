'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');
const { displayView } = require('../server/display-view');
const { idToken } = require('../tv-host/qa-pco');
const sha = value => crypto.createHash('sha256').update(value).digest('base64url');
const { startMockPco } = require('./helpers/mock-pco');
const { quietLogger } = require('./helpers/util');

test('every kiosk moves through setup, sign-in, ready and timer', () => {
  const idle = { active: false, setupRequired: true, pcoConnected: false, locator: 'servicetimer://pair?x' };
  const screens = [
    [{ ...idle }, 'setup', 'large'],
    [{ ...idle, locator: null }, 'setup', null],
    [{ ...idle, setupRequired: false }, 'signin', 'large'],
    [{ ...idle, setupRequired: false, pcoConnected: true, organization: 'Example Church' }, 'ready', 'small'],
    [{ active: true, title: 'Welcome', name: 'Sunday', deadline: 1, mode: 'Full item length', next: 'Talk', locator: null }, 'timer', null],
  ];
  for (const [snapshot, screen, qr] of screens) {
    const view = displayView(snapshot);
    assert.equal(view.screen, screen);
    assert.equal(view.qr, qr);
    assert.ok(view.title);
    assert.ok(view.message);
  }
  assert.equal(displayView(screens[3][0]).detail, 'Example Church · Connected');
  assert.equal(displayView(screens[4][0]).next, 'Next · Talk');
  assert.equal(displayView({ ...screens[4][0], hold: true, deadline: null }).message, 'Emergency hold · Stand by');
  assert.equal(displayView({ ...screens[4][0], deadline: null }).message, 'Paused');
  assert.match(displayView({ ...idle, locator: null }, { localSignIn: true }).message, /on this computer/);
  assert.match(displayView({ ...idle, wifi: { ssid: 'Fixture' } }).message, /Join Fixture/);
});

async function fixture(t, { apiKey = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-screen-'));
  const configPath = path.join(dir, 'config.json');
  const mock = await startMockPco({ requiredAuth: 'fixture-bearer' });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  process.env.KIOSK_CERT = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  let clock = Date.now();
  const config = loadConfig(configPath);
  config.pco.apiKey = apiKey;
  const tokens = {
    exchange: values => ({ access_token: 'fixture-bearer', refresh_token: 'fixture-refresh', expires_in: 3600, id_token: idToken(values.code_verifier, sha, { organization_name: 'Example Church' }) }),
    refresh() { throw new Error('unexpected refresh'); }, revoke() {},
  };
  const { app } = createApp({ config, configPath, logger: quietLogger, setupOptions: { tokens, now: () => clock } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close(); server.closeAllConnections();
    await mock.close();
    delete process.env.KIOSK_PCO_API_BASE; delete process.env.KIOSK_CERT;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, body, headers = {}) => {
    const res = await fetch(`${base}/api/${route}`, { method: body ? 'POST' : 'GET', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), cookie: res.headers.get('set-cookie')?.split(';')[0],
      data: text.startsWith('{') ? JSON.parse(text) : text };
  };
  return { call, base, config, configPath, advance: ms => { clock += ms; } };
}

test('a computer kiosk can be set up and signed in without a phone', async t => {
  const { call, config, configPath } = await fixture(t, { apiKey: 'old-key' });
  assert.equal((await call('display')).data.view.screen, 'setup');
  const admin = { username: 'owner', password: 'synthetic-password' };
  assert.equal((await call('auth/setup', admin)).status, 200);
  assert.equal((await call('display')).data.view.screen, 'signin');

  const auth = new URL((await call('pco/oauth/start', {})).data.url);
  assert.equal(auth.searchParams.get('redirect_uri'), 'http://127.0.0.1:3001/api/pco/oauth/callback');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  const state = auth.searchParams.get('state');
  const callback = (query, headers) => call('pco/oauth/callback?' + new URLSearchParams(query), undefined, headers);
  assert.equal((await callback({ code: 'x', state }, { 'X-Forwarded-For': '192.0.2.10' })).status, 403);
  assert.match((await callback({ code: 'x', state: 'wrong' })).location, /#error$/);
  assert.match((await callback({ error: 'access_denied', state })).location, /#cancelled$/);
  // The redirect back from Planning Center is a cross-site navigation.
  assert.match((await callback({ code: 'x', state }, { 'Sec-Fetch-Site': 'cross-site' })).location, /#connected$/);
  assert.match((await callback({ code: 'x', state })).location, /#error$/);

  const ready = (await call('display')).data;
  assert.equal(ready.view.screen, 'ready');
  assert.equal(ready.organization, 'Example Church');
  assert.equal(config.pco.apiKey, null);
  assert.doesNotMatch(fs.readFileSync(configPath, 'utf8'), /old-key|fixture-bearer|fixture-refresh/);
});

test('a phone sign-in cannot be finished through the local callback', async t => {
  const { call } = await fixture(t);
  const phone = { 'X-Forwarded-For': '192.0.2.10' };
  const setupToken = new URL((await call('display')).data.locator).searchParams.get('setupToken');
  const { cookie } = await call('auth/setup', { username: 'owner', password: 'synthetic-password', setupToken }, phone);
  const started = await call('pco/oauth/start', {}, { ...phone, Cookie: cookie });
  const state = new URL(started.data.url).searchParams.get('state');
  assert.match((await call('pco/oauth/callback?code=x&state=' + state)).location, /#error$/);
  assert.equal((await call('pco/oauth/finish', { code: 'x', state }, { ...phone, Cookie: cookie })).data.connected, true);
});

test('pairing codes stay on the kiosk screen, which also reports its presence', async t => {
  const { call, base, advance } = await fixture(t);
  const phone = { 'X-Forwarded-For': '192.0.2.10' };
  assert.equal((await call('health')).data.kiosk.connected, false);
  const setupToken = new URL((await call('display')).data.locator).searchParams.get('setupToken');
  assert.equal((await call('health')).data.kiosk.connected, true);
  advance(6000);
  assert.equal((await call('health')).data.kiosk.connected, false);
  const { cookie } = await call('auth/setup', { username: 'owner', password: 'synthetic-password', setupToken }, phone);
  const { id } = (await call('pairing/start', {}, phone)).data;
  const remote = (await call('display', undefined, { ...phone, Cookie: cookie })).data;
  assert.equal(remote.view.screen, 'signin');
  for (const key of ['locator', 'symbols', 'wifi']) assert.equal(key in remote, false);
  assert.equal((await call('health')).data.kiosk.connected, false);
  assert.equal((await call('display')).data.symbols.split(' ').length, 5);
  assert.equal((await call('pairing/finish', { id, confirm: true }, phone)).status, 200);
  assert.equal((await call('display', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 401);
  for (const old of ['/nowplaying', '/timer.html?tv']) {
    assert.equal((await fetch(base + old, { redirect: 'manual' })).headers.get('location'), '/kiosk');
  }
});
