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
const { idToken } = require('../tv-host/qa-pco');
const sha = value => crypto.createHash('sha256').update(value).digest('base64url');
const { startMockPco } = require('./helpers/mock-pco');

test('fresh computer: phone QR, PKCE, import, playback, restart, rotation and disconnect', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-setup-'));
  const configPath = path.join(dir, 'config.json');
  const file = configPath + '.pco-credentials';
  const mock = await startMockPco({ requiredAuth: 'fixture-bearer' });
  const servers = [];
  t.after(async () => {
    for (const server of servers) server.close();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.KIOSK_PCO_API_KEY;
  process.env.KIOSK_CERT = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + mock.port + '/services/v2';
  let now = Date.now(), refreshed = 0, revoked = false, auth;
  const result = refresh_token => ({ access_token: 'fixture-bearer', expires_in: 3600, refresh_token });
  const tokens = {
    exchange(values) {
      assert.equal(values.code, 'sample');
      assert.equal(values.redirect_uri, 'http://127.0.0.1:3001/api/pco/oauth/callback');
      assert.equal(crypto.createHash('sha256').update(values.code_verifier).digest('base64url'),
        auth.get('code_challenge'));
      return { ...result('original-fixture'), id_token: idToken(values.code_verifier, sha, { organization_name: 'Example Church' }) };
    },
    refresh(values) {
      assert.equal(values.refresh_token, 'original-fixture');
      refreshed++;
      return result('rotated-fixture');
    },
    revoke(values) { assert.equal(values.token, 'rotated-fixture'); revoked = true; },
  };
  async function boot() {
    const { app } = createApp({ configPath, config: loadConfig(configPath),
      setupOptions: { tokens, now: () => now } });
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    let cookie;
    return async (route, body, local = false) => {
      const headers = { 'Content-Type': 'application/json' };
      if (!local) headers['X-Forwarded-For'] = '192.0.2.10';
      if (cookie && !local) headers.Cookie = cookie;
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
        headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      const text = await res.text();
      assert.doesNotMatch(text, /fixture-bearer|original-fixture|rotated-fixture|code_verifier/);
      return { status: res.status, data: text.startsWith('{') ? JSON.parse(text) : text };
    };
  }
  let call = await boot();
  const scan = async () => new URL((await call('display', undefined, true)).data.locator).searchParams;
  assert.equal((await call('auth/status')).data.setupTokenRequired, true);
  assert.equal((await call('display')).status, 401);
  const expired = (await scan()).get('setupToken');
  const admin = { username: 'operator-admin', password: 'synthetic-password' };
  assert.equal((await call('auth/setup', admin)).status, 403);
  now += 181000;
  assert.equal((await call('auth/setup', { ...admin, setupToken: expired })).status, 403);
  const qr = await scan();
  const cert = new crypto.X509Certificate(fs.readFileSync(process.env.KIOSK_CERT));
  assert.equal(qr.get('id'), crypto.createHash('sha256').update(cert.raw).digest('base64'));
  const claim = { ...admin, setupToken: qr.get('setupToken') };
  assert.notEqual(claim.setupToken, expired);
  assert.equal((await call('auth/setup', claim)).data.authenticated, true);
  assert.equal((await call('auth/setup', claim)).status, 409);
  assert.equal((await scan()).has('setupToken'), false);
  assert.equal((await call('state')).data.capabilities.pcoOAuth, 1);
  auth = new URL((await call('pco/oauth/start', {})).data.url).searchParams;
  assert.equal(auth.get('code_challenge_method'), 'S256');
  assert.equal((await call('pco/oauth/finish', { code: 'sample', state: 'wrong' })).status, 400);
  const finish = { code: 'sample', state: auth.get('state') };
  assert.equal((await call('pco/oauth/finish', finish)).data.connected, true);
  assert.equal((await call('state')).data.pco.organization, 'Example Church');
  assert.equal((await call('pco/oauth/finish', finish)).status, 400);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok((await call('pco/plans')).data.groups.length);
  const id = (await call('pco/import', { planIds: ['90197325'] })).data.created[0].id;
  const { planHash } = (await call('timer/plan', { id })).data;
  assert.ok(planHash);
  const revision = (await call('timer')).data.revision;
  assert.equal((await call('timer', { action: 'load', id, planHash, revision })).status, 200);
  const loaded = (await call('timer')).data;
  assert.equal((await call('timer', { action: 'start', revision: loaded.revision, indexAtClick: loaded.index })).status, 200);
  assert.doesNotMatch(fs.readFileSync(configPath, 'utf8'), /fixture-bearer|original-fixture|setupToken/);
  servers[0].close();
  call = await boot();
  assert.equal((await call('auth/login', admin)).status, 200);
  assert.equal((await call('pco/status')).data.connected, true);
  now += 3600000;
  const plans = await Promise.all([call('pco/plans'), call('pco/plans')]);
  assert.ok(plans.every(r => r.status === 200));
  assert.equal(refreshed, 1);
  assert.equal((await call('pco/oauth/disconnect', {})).data.connected, false);
  assert.ok(revoked);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await call('timer')).status, 200);
});

test('sign-in uses the public client and an owner-only file across restart', async t => {
  const { computerSetup } = require('../server/computer-setup');
  const { OAUTH_BASE } = require('../server/kiosk-setup');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-transport-'));
  const configPath = path.join(dir, 'config.json');
  const original = global.fetch;
  t.after(() => { global.fetch = original; fs.rmSync(dir, { recursive: true, force: true }); });
  const admin = { username: 'Owner', role: 'admin' };
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push(url);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.ok(options.body instanceof URLSearchParams);
    assert.equal(options.body.has('client_secret'), false);
    assert.match(options.headers['User-Agent'], /github.com/);
    if (url === OAUTH_BASE + '/revoke') {
      assert.equal(options.body.get('token'), 'test-refresh');
      return new Response(null, { status: 204 });
    }
    assert.equal(url, OAUTH_BASE + '/token');
    assert.equal(options.body.get('grant_type'), 'authorization_code');
    return Response.json({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600, id_token: idToken(options.body.get('code_verifier'), sha) });
  };
  let tied = null;
  const church = { get: () => tied, set: value => { tied = value; } };
  const create = () => computerSetup({ configPath, church, admin: { configured: () => true } });
  const setup = create();
  const { url } = await setup.start(admin);
  await setup.finish(admin, { state: new URL(url).searchParams.get('state'), code: 'test-code' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(configPath + '.pco-credentials').mode & 0o777, 0o600);
  const again = create();
  assert.equal(await again.credential(), 'test-access');
  await again.disconnect(admin);
  assert.deepEqual(calls, [OAUTH_BASE + '/token', OAUTH_BASE + '/revoke']);
  assert.equal(create().connected(), false);
});
