'use strict';

// Signing in to a kiosk with a Planning Center account, on the bundled host that
// the TV, Mac and Windows apps run and on the Linux server.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { tvFixture } = require('./helpers/tv-fixture');
const { idToken } = require('../tv-host/qa-pco');
const { readIdentity } = require('../server/identity');
const { CLIENT_ID } = require('../server/kiosk-setup');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');

const sha = value => crypto.createHash('sha256').update(value).digest('base64url');
const admin = { username: 'Local admin', password: 'synthetic-password' };

// One client with its own cookie, like one phone.
function native(context) {
  return () => {
    let cookie;
    return async (route, body, peer = '192.0.2.10') => {
      const reply = JSON.parse(await context.serviceTimerDispatch(JSON.stringify({ method: body ? 'POST' : 'GET', path: '/api/' + route, body, peer,
        headers: { 'content-type': 'application/json', ...(cookie && { cookie }) } })));
      if (reply.headers['Set-Cookie']) cookie = reply.headers['Set-Cookie'].split(';')[0];
      return { status: reply.status, data: reply.body };
    };
  };
}

async function hosts(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-accounts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = tvFixture(dir);
  const context = fixture.boot();
  const tv = { client: native(context), person: fixture.person, fingerprint: crypto.createHash('sha256').update('synthetic').digest('base64'),
    code: 'synthetic-code', token: () => new URL(JSON.parse(context.serviceTimerDisplay('["https://192.0.2.4:8443"]')).locator).searchParams.get('setupToken'),
    saved: () => JSON.stringify([...fixture.storage]) };

  const configPath = path.join(dir, 'config.json');
  process.env.KIOSK_CERT = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  const person = {}, revoked = [];
  const { app } = createApp({ config: loadConfig(configPath), configPath, logger: { warn() {}, error() {}, log() {} }, setupOptions: { tokens: {
    exchange: values => ({ access_token: 'one-time-access', refresh_token: 'one-time-refresh', expires_in: 3600, id_token: idToken(values.code_verifier, sha, person) }),
    revoke: values => { revoked.push(values.token); }, refresh() { throw new Error('unexpected'); } } } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const request = (route, body, headers) => fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const linux = { person, code: 'any-code', revoked,
    fingerprint: crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(process.env.KIOSK_CERT)).raw).digest('base64'),
    token: async () => new URL((await (await request('display')).json()).locator).searchParams.get('setupToken'),
    saved: () => fs.readFileSync(configPath, 'utf8'),
    client() {
      let cookie;
      return async (route, body, peer = '192.0.2.10') => {
        const reply = await request(route, body, { 'X-Forwarded-For': peer, ...(cookie && { Cookie: cookie }) });
        if (reply.headers.has('set-cookie')) cookie = reply.headers.get('set-cookie').split(';')[0];
        return { status: reply.status, data: await reply.json().catch(() => ({})) };
      };
    } };
  return { tv, linux };
}

async function signIn(kiosk, call, claims = {}, peer) {
  const started = await call('auth/planning-center/start', {}, peer);
  assert.equal(started.status, 200);
  const params = new URL(started.data.url).searchParams;
  assert.equal(params.get('scope'), 'openid');
  assert.equal(params.get('state'), sha(`${started.data.binding}.${kiosk.fingerprint}`));
  for (const key of Object.keys(kiosk.person)) delete kiosk.person[key];
  Object.assign(kiosk.person, claims);
  const body = { code: kiosk.code, state: params.get('state') };
  return { ...await call('auth/planning-center/finish', body, peer), body };
}

for (const name of ['tv', 'linux']) test(`${name}: only people from the kiosk's church can sign in with Planning Center`, async t => {
  const kiosk = (await hosts(t))[name];
  const owner = kiosk.client();
  assert.equal((await owner('auth/planning-center/start', {})).data.code, 'not_connected');
  assert.equal((await owner('auth/setup', { ...admin, setupToken: await kiosk.token() })).status, 200);
  assert.equal((await owner('auth/status')).data.planningCenter, false);
  assert.equal((await owner('auth/planning-center/start', {})).data.code, 'not_connected');

  const state = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  const connected = await owner('pco/oauth/finish', { code: kiosk.code, state });
  assert.equal(connected.data.organization, 'Synthetic church');
  assert.equal((await owner('auth/status')).data.planningCenter, true);

  // Another member controls the timer but not the kiosk itself.
  const member = kiosk.client();
  const joined = await signIn(kiosk, member, { sub: '502', name: 'Robin Example' });
  assert.deepEqual(joined.data.account, { username: 'Robin Example', role: 'operator', planningCenter: true });
  assert.equal((await member('timer')).status, 200);
  assert.equal((await member('operators')).status, 403);
  assert.equal((await member('auth/planning-center/finish', joined.body)).status, 400, 'a sign-in works once');

  // Whoever connected the kiosk manages it.
  const connector = kiosk.client();
  assert.equal((await signIn(kiosk, connector)).data.account.role, 'admin');
  assert.equal((await connector('operators')).status, 200);

  const stranger = kiosk.client();
  const refused = await signIn(kiosk, stranger, { organization_id: 78 }, '192.0.2.20');
  assert.deepEqual([refused.status, refused.data.code], [403, 'other_church']);
  assert.equal((await stranger('timer', undefined, '192.0.2.20')).status, 401);
  assert.equal((await signIn(kiosk, stranger, { nonce: 'another sign-in' }, '192.0.2.20')).status, 502);

  // Reconnecting cannot move the kiosk to another church.
  kiosk.person.organization_id = 78;
  delete kiosk.person.nonce;
  const again = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  assert.equal((await owner('pco/oauth/finish', { code: kiosk.code, state: again })).data.code, 'other_church');

  assert.equal((await member('timer')).status, 200);
  assert.equal((await owner('pco/oauth/disconnect', {})).data.connected, false);
  assert.equal((await member('timer')).status, 401, 'disconnecting ends Planning Center sessions');
  assert.equal((await owner('timer')).status, 200, 'the kiosk account keeps working');
  assert.equal((await kiosk.client()('auth/login', admin)).status, 200);
  assert.doesNotMatch(kiosk.saved(), /one-time|Robin/);
  if (kiosk.revoked) assert.ok(kiosk.revoked.length >= 4);
});

test('identity tokens must be for this app, this sign-in and still valid', () => {
  const now = Date.now(), nonce = sha('nonce.verifier');
  const read = claims => readIdentity(idToken('verifier', sha, claims), { clientId: CLIENT_ID, nonce, now });
  assert.deepEqual(read({}), { id: '501', organizationId: '77', name: 'Sam Example', organizationName: 'Synthetic church' });
  for (const claims of [{ iss: 'https://example.com' }, { aud: 'another-app' }, { nonce: undefined }, { exp: now / 1000 - 3600 }, { exp: undefined },
    { sub: '' }, { organization_id: undefined }, { organization_id: { id: 77 } }]) assert.equal(read(claims), null);
  const real = Buffer.from(JSON.stringify({ iss: 'https://api.planningcenteronline.com', aud: CLIENT_ID, nonce, exp: now, sub: 5, organization_id: 7, name: 'Zoë 김' })).toString('base64url');
  assert.equal(readIdentity(`x.${real}.y`, { clientId: CLIENT_ID, nonce, now }).name, 'Zoë 김');
  for (const bad of ['', 'a.b', 'a.!.c', 'a.e30.c']) assert.equal(readIdentity(bad, { clientId: CLIENT_ID, nonce, now }), null);
});
