'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { idToken } = require('../tv-host/qa-pco');
const sha = value => crypto.createHash('sha256').update(value).digest('base64url');
const { createSetup, CLIENT_ID, CALLBACK } = require('../server/kiosk-setup');

function fixture({ person = {} } = {}) {
  let now = 1700000000000;
  let record;
  let account;
  const calls = [];
  const storage = {
    async load() { return record; },
    async save(value) { record = value; calls.push('saved'); },
    async clear() { record = undefined; calls.push('cleared'); },
  };
  const admin = {
    configured: () => !!account,
    async create(username) { account = { username, role: 'admin' }; return { account, session: 'synthetic-session' }; },
  };
  let exchange;
  const tokens = {
    async exchange(data) { exchange = data; calls.push('exchange'); return { access_token: 'first-access', refresh_token: 'first-refresh', expires_in: 7200, id_token: idToken(data.code_verifier, sha, person) }; },
    async refresh(data) {
      assert.equal(data.refresh_token, 'first-refresh');
      calls.push('refresh');
      return { access_token: 'second-access', refresh_token: 'second-refresh', expires_in: 7200 };
    },
    async revoke(data) { assert.equal(data.token, 'second-refresh'); calls.push('revoked'); },
  };
  let tied = null;
  const church = { get: () => tied, set: value => { tied = value; } };
  const flow = createSetup({ church, now: () => now, randomToken: () => crypto.randomBytes(32).toString('base64url'),
    challenge: value => crypto.createHash('sha256').update(value).digest('base64url'),
    equal: (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)), storage, tokens, admin });
  const qr = () => new URL(flow.setupQr(['https://tv.local:8443'], 'synthetic-fingerprint').locator);
  return { flow, qr, church, person, advance(ms) { now += ms; }, calls, storage, tokens, exchange: () => exchange };
}
const actor = { username: 'Admin', role: 'admin' };

test('TV setup QR rotates, requires physical token and cannot claim twice', async () => {
  const { flow, qr, advance } = fixture();
  const first = qr();
  assert.equal(first.searchParams.get('address'), 'https://tv.local:8443');
  assert.equal(first.searchParams.get('id'), 'synthetic-fingerprint');
  const old = first.searchParams.get('setupToken');
  assert.equal(qr().searchParams.get('setupToken'), old);
  advance(180001);
  const fresh = qr().searchParams.get('setupToken');
  assert.notEqual(fresh, old);
  await assert.rejects(flow.createAdmin({ username: 'Admin', password: 'synthetic', setupToken: old }), { status: 403 });
  await assert.rejects(flow.createAdmin({ username: 'Admin', password: 'short', setupToken: fresh }), { status: 400 });
  const [a, b] = await Promise.allSettled([flow.createAdmin({ username: 'Admin', password: 'synthetic', setupToken: fresh }), flow.createAdmin({ username: 'Other', password: 'synthetic', setupToken: fresh })]);
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'rejected');
  assert.equal(flow.setupQr(['https://tv.local'], 'synthetic-fingerprint'), null);
});

test('TV owns PKCE verifier, authorizes admin, rotates refresh once, and revokes', async () => {
  const { flow, advance, calls, storage, exchange } = fixture();
  await assert.rejects(flow.start({ ...actor, role: 'operator' }), { status: 403 });
  const authorization = new URL((await flow.start(actor)).url);
  const state = authorization.searchParams.get('state');
  const challenge = authorization.searchParams.get('code_challenge');
  assert.equal(authorization.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(authorization.searchParams.get('redirect_uri'), CALLBACK);
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorization.searchParams.has('client_secret'), false);
  assert.equal(authorization.searchParams.has('code_verifier'), false);
  await assert.rejects(flow.finish({ ...actor, username: 'Other' }, { state, code: 'synthetic' }), { status: 400 });
  await assert.rejects(flow.finish(actor, { state: 'incorrect', code: 'synthetic' }), { status: 400 });
  assert.deepEqual(await flow.finish(actor, { state, code: 'synthetic' }), { connected: true, organization: 'Synthetic church' });
  assert.equal(crypto.createHash('sha256').update(exchange().code_verifier).digest('base64url'), challenge);
  assert.equal(exchange().client_secret, undefined);
  await assert.rejects(flow.finish(actor, { state, code: 'synthetic' }), { status: 400 });
  assert.equal(await flow.credential(), 'first-access');
  advance(6900001);
  assert.deepEqual(await Promise.all([flow.credential(), flow.credential()]), ['second-access', 'second-access']);
  assert.equal(calls.filter(v => v === 'refresh').length, 1);
  assert.equal((await storage.load()).refreshToken, 'second-refresh');
  assert.deepEqual(await flow.status(), { configured: true, connected: true, oauthSupported: true, signInRequired: false });
  await flow.disconnect(actor);
  assert.deepEqual(calls, ['exchange', 'saved', 'refresh', 'saved', 'revoked', 'cleared']);
  assert.equal(await flow.credential(), null);
});

test('OAuth state expires, and stale refresh credentials require sign-in', async () => {
  const { flow, advance, storage, calls } = fixture();
  const url = new URL((await flow.start(actor)).url);
  advance(600001);
  await assert.rejects(flow.finish(actor, { state: url.searchParams.get('state'), code: 'synthetic' }), { status: 400 });
  assert.deepEqual(calls, []);
  const next = new URL((await flow.start(actor)).url);
  await flow.finish(actor, { state: next.searchParams.get('state'), code: 'synthetic' });
  advance(90 * 24 * 60 * 60 * 1000);
  assert.equal(await flow.credential(), null);
  assert.equal((await flow.status()).signInRequired, true);
  assert.ok(await storage.load());
});


test('revoked refresh credentials are cleared while temporary failures preserve them', async () => {
  const { flow, advance, storage, tokens } = fixture();
  const url = new URL((await flow.start(actor)).url);
  await flow.finish(actor, { state: url.searchParams.get('state'), code: 'synthetic' });
  advance(7000000);
  tokens.refresh = async () => { throw new Error('temporary outage'); };
  await assert.rejects(flow.credential(), /temporary outage/);
  assert.ok(await storage.load());
  tokens.refresh = async () => { const error = new Error('revoked'); error.code = 'invalid_grant'; throw error; };
  assert.equal(await flow.credential(), null);
  assert.equal(await storage.load(), undefined);
  assert.equal((await flow.status()).signInRequired, true);
});
