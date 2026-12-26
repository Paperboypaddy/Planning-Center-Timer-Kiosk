'use strict';

// Signing in to a kiosk with a Planning Center account, on the bundled hosts that
// the TV, Mac, Windows and Linux apps run.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { tvFixture, tvPhone } = require('./helpers/tv-fixture');
const { idToken } = require('../tv-host/qa-pco');
const { readIdentity } = require('../server/identity');
const { CLIENT_ID } = require('../server/kiosk-setup');
const { createKiosk, setupToken } = require('./helpers/kiosk');

const sha = value => crypto.createHash('sha256').update(value).digest('base64url');
const admin = { username: 'Local admin', password: 'synthetic-password' };

const hosts = {
  tv() {
    const fixture = tvFixture();
    const context = fixture.boot();
    return { client: () => tvPhone(context), person: fixture.person, fingerprint: crypto.createHash('sha256').update('synthetic').digest('base64'),
      token: () => new URL(JSON.parse(context.serviceTimerDisplay('["https://192.0.2.4:8443"]')).locator).searchParams.get('setupToken'),
      saved: () => JSON.stringify([...fixture.storage]) };
  },
  linux() {
    const person = {};
    const fixture = createKiosk({ people: { 'synthetic-code': person } });
    const kiosk = fixture.boot();
    // Each client passes the address it calls from.
    const client = () => {
      const phones = {};
      return (route, body, peer = '192.0.2.10') => (phones[peer] ||= kiosk.phone(peer))(route, body);
    };
    return { client, person, fingerprint: fixture.fingerprint, token: () => setupToken(kiosk),
      saved: () => JSON.stringify([...fixture.storage]), revoked: () => fixture.tokenRequests.filter(({ path }) => path === '/oauth/revoke') };
  },
};

async function signIn(kiosk, call, claims = {}, peer) {
  const started = await call('auth/planning-center/start', {}, peer);
  assert.equal(started.status, 200);
  const params = new URL(started.data.url).searchParams;
  assert.equal(params.get('scope'), 'openid');
  assert.equal(params.get('state'), sha(`${started.data.binding}.${kiosk.fingerprint}`));
  for (const key of Object.keys(kiosk.person)) delete kiosk.person[key];
  Object.assign(kiosk.person, claims);
  const body = { code: 'synthetic-code', state: params.get('state') };
  return { ...await call('auth/planning-center/finish', body, peer), body };
}

for (const name of ['tv', 'linux']) test(`${name}: only people from the kiosk's church can sign in with Planning Center`, async () => {
  const kiosk = hosts[name]();
  const owner = kiosk.client();
  assert.equal((await owner('auth/planning-center/start', {})).data.code, 'not_connected');
  assert.equal((await owner('auth/setup', { ...admin, setupToken: kiosk.token() })).status, 200);
  assert.equal((await owner('auth/status')).data.planningCenter, false);
  assert.equal((await owner('auth/planning-center/start', {})).data.code, 'not_connected');

  const state = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  const connected = await owner('pco/oauth/finish', { code: 'synthetic-code', state });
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
  assert.equal((await owner('pco/oauth/finish', { code: 'synthetic-code', state: again })).data.code, 'other_church');

  assert.equal((await member('timer')).status, 200);
  assert.equal((await owner('pco/oauth/disconnect', {})).data.connected, false);
  assert.equal((await member('timer')).status, 401, 'disconnecting ends Planning Center sessions');
  assert.equal((await owner('timer')).status, 200, 'the kiosk account keeps working');
  assert.equal((await kiosk.client()('auth/login', admin)).status, 200);
  assert.doesNotMatch(kiosk.saved(), /Robin|access|refresh/);
  if (kiosk.revoked) assert.ok(kiosk.revoked().length >= 4);
});

for (const name of ['tv', 'linux']) test(`${name}: an administrator decides what each Planning Center person can do`, async () => {
  const kiosk = hosts[name]();
  const owner = kiosk.client();
  await owner('auth/setup', { ...admin, setupToken: kiosk.token() });
  assert.equal((await owner('operators')).data.people, undefined, 'no church yet');
  assert.equal((await owner('operators/new-people', { role: 'viewer' })).status, 409);
  const state = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  await owner('pco/oauth/finish', { code: 'synthetic-code', state });

  const robin = kiosk.client(), claims = { sub: '502', name: 'Robin Example' };
  await signIn(kiosk, robin, claims);
  assert.deepEqual((await owner('operators')).data.people, [{ id: '502', name: 'Robin Example', role: 'operator' }]);
  assert.equal((await robin('operators/people', { id: '502', role: 'admin' })).status, 403, 'only administrators choose');

  // It applies at once, without signing in again.
  assert.equal((await owner('operators/people', { id: '502', role: 'viewer' })).data.people[0].role, 'viewer');
  assert.deepEqual((await robin('timer')).status, 200);
  assert.equal((await robin('timer', { action: 'start' })).status, 403);
  assert.equal((await robin('auth/status')).data.account.role, 'viewer');
  assert.equal((await signIn(kiosk, robin, { ...claims, name: 'Robin Renamed' })).data.account.role, 'viewer', 'also the next time');
  assert.equal((await owner('operators')).data.people[0].name, 'Robin Renamed');

  // An administrator cannot lock themselves out by mistake.
  await owner('operators/people', { id: '502', role: 'admin' });
  assert.equal((await robin('operators')).data.people[0].self, true);
  assert.equal((await robin('operators/people', { id: '502', role: 'none' })).status, 400);

  await owner('operators/people', { id: '502', role: 'none' });
  assert.equal((await robin('timer')).status, 401);
  assert.deepEqual((({ status, data }) => [status, data.code])(await signIn(kiosk, robin, claims, '192.0.2.30')), [403, 'no_access']);

  // Somebody new can be kept out until an administrator lets them in.
  assert.equal((await owner('operators/new-people', { role: 'admin' })).status, 400);
  assert.equal((await owner('operators/new-people', { role: 'none' })).data.newPeople, 'none');
  const kim = kiosk.client(), other = { sub: '503', name: 'Kim Example' };
  assert.equal((await signIn(kiosk, kim, other, '192.0.2.31')).data.code, 'no_access');
  await owner('operators/people', { id: '503', role: 'operator' });
  assert.equal((await signIn(kiosk, kim, other, '192.0.2.31')).data.account.role, 'operator');
  // Whoever connected the kiosk still manages it.
  assert.equal((await signIn(kiosk, kiosk.client(), {}, '192.0.2.32')).data.account.role, 'admin');

  for (const body of [{ id: '999', role: 'viewer' }, { role: 'viewer' }]) assert.equal((await owner('operators/people', body)).status, 404);
  assert.equal((await owner('operators/people', { id: '503', role: 'owner' })).status, 400);

  // Connecting again keeps every choice.
  delete kiosk.person.sub;
  const again = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  for (const key of Object.keys(kiosk.person)) delete kiosk.person[key];
  assert.equal((await owner('pco/oauth/finish', { code: 'synthetic-code', state: again })).status, 200);
  const kept = (await owner('operators')).data;
  assert.deepEqual([kept.newPeople, kept.people.find(({ id }) => id === '502').role], ['none', 'none']);
});

async function begin(call, route = 'pco/oauth') {
  const started = await call(route + '/start', {});
  assert.equal(started.status, 200);
  return { code: 'synthetic-code', state: new URL(started.data.url).searchParams.get('state') };
}

test('only the account that started a connection can finish, even with matching display names', async () => {
  const kiosk = hosts.linux();
  const owner = kiosk.client(), first = kiosk.client(), second = kiosk.client();
  await owner('auth/setup', { ...admin, setupToken: kiosk.token() });
  await owner('pco/oauth/finish', await begin(owner));
  await signIn(kiosk, first, { sub: '501', name: admin.username });
  await signIn(kiosk, second, { sub: '502', name: admin.username });
  await owner('operators/people', { id: '502', role: 'admin' });

  const attempt = await begin(first);
  for (const other of [owner, second]) {
    assert.equal((await other('pco/oauth/finish', attempt)).status, 400);
  }
  const renamed = kiosk.client();
  await signIn(kiosk, renamed, { sub: '501', name: 'New name' });
  assert.equal((await renamed('pco/oauth/finish', attempt)).status, 200);
});

test('a member already signed in receives the current role on connection and default changes', async () => {
  const kiosk = hosts.linux();
  const owner = kiosk.client(), member = kiosk.client(), connector = kiosk.client();
  await owner('auth/setup', { ...admin, setupToken: kiosk.token() });
  await owner('pco/oauth/finish', await begin(owner));
  await signIn(kiosk, member, { sub: '502' });
  await signIn(kiosk, connector, { sub: '503' });
  assert.equal((await connector('operators')).status, 403);
  assert.equal((await owner('pco/oauth/finish', await begin(owner))).status, 200);
  assert.equal((await connector('operators')).status, 200);
  await owner('operators/new-people', { role: 'viewer' });
  assert.equal((await member('auth/status')).data.account.role, 'viewer');
  await owner('operators/new-people', { role: 'none' });
  assert.equal((await member('timer')).status, 401);
  assert.equal((await connector('operators')).status, 200);
});

test('a pending member sign-in expires at ten minutes, before exchanging its code', async () => {
  let now = Date.now();
  const fixture = createKiosk({ now: () => now });
  const kiosk = fixture.boot(), member = kiosk.phone();
  await kiosk.local('auth/setup', admin);
  await kiosk.local('pco/oauth/finish', await begin(kiosk.local));
  const first = await begin(member, 'auth/planning-center');
  now += 1;
  const second = await begin(member, 'auth/planning-center');
  now += 10 * 60 * 1000 - 1;
  assert.equal((await member('auth/planning-center/finish', first)).status, 400);
  assert.equal(fixture.tokenRequests.length, 1, 'only the kiosk connection');
  assert.equal((await member('auth/planning-center/finish', second)).status, 200);
});

test('the 500-person list preserves access decisions and stores no email', async () => {
  const people = Array.from({ length: 500 }, (_, i) => ({ id: String(i + 1), name: 'Member ' + (i + 1) }));
  people[0].role = 'none';
  const fixture = createKiosk({ config: { church: { id: '77', admins: [], people } },
    people: { 'synthetic-code': { sub: '501', name: 'New member', email: 'new@example.org' } } });
  const kiosk = fixture.boot();
  await kiosk.local('auth/setup', admin);
  const phone = kiosk.phone();
  assert.equal((await phone('auth/planning-center/finish', await begin(phone, 'auth/planning-center'))).status, 200);
  const saved = fixture.config().church.people;
  assert.equal(saved.length, 500);
  assert.deepEqual(saved[0], people[0]);
  assert.ok(!saved.some(person => person.id === '2'));
  assert.deepEqual(saved.at(-1), { id: '501', name: 'New member' });
  assert.doesNotMatch(JSON.stringify([...fixture.storage]), /new@example\.org/);
});

test('DELETE disconnects the church, cancels pending sign-ins and leaves kiosk accounts intact', async () => {
  const fixture = createKiosk();
  const kiosk = fixture.boot(), owner = kiosk.phone(), member = kiosk.phone();
  await owner('auth/setup', { ...admin, setupToken: setupToken(kiosk) });
  await owner('pco/oauth/finish', await begin(owner));
  const token = fixture.storage.get('host.oauth').refreshToken;
  await member('auth/planning-center/finish', await begin(member, 'auth/planning-center'));
  assert.equal((await member('timer')).status, 200);
  const pending = await begin(member, 'auth/planning-center'), connection = await begin(owner);

  assert.equal((await owner('pco/oauth', undefined, { method: 'DELETE' })).data.connected, false);
  assert.deepEqual(fixture.tokenRequests.at(-1), { path: '/oauth/revoke', form: { client_id: CLIENT_ID, token } });
  assert.equal(fixture.storage.has('host.oauth'), false);
  assert.equal(fixture.config().church, null);
  assert.equal(fixture.config().organization, null);
  assert.equal((await member('timer')).status, 401);
  assert.equal((await owner('timer')).status, 200);
  assert.equal((await owner('pco/oauth/finish', connection)).status, 400);
  assert.equal((await member('auth/planning-center/finish', pending)).status, 400);
  assert.equal((await fixture.boot().phone()('auth/status')).data.planningCenter, false);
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

for (const name of ['tv', 'linux']) test(`${name}: sign-ins that Planning Center refuses count against the limit`, async () => {
  const kiosk = hosts[name]();
  const owner = kiosk.client();
  assert.equal((await owner('auth/setup', { ...admin, setupToken: kiosk.token() })).status, 200);
  const state = new URL((await owner('pco/oauth/start', {})).data.url).searchParams.get('state');
  assert.equal((await owner('pco/oauth/finish', { code: 'synthetic-code', state })).status, 200);
  const stranger = kiosk.client();
  const statuses = [];
  for (let i = 0; i < 7; i++) {
    const call = stranger;
    const started = await call('auth/planning-center/start', {}, '192.0.2.66');
    if (started.status !== 200) { statuses.push(started.status); continue; }
    const params = new URL(started.data.url).searchParams;
    statuses.push((await call('auth/planning-center/finish', { code: 'refused-code', state: params.get('state') }, '192.0.2.66')).status);
  }
  assert.equal(statuses.at(-1), 429);
  assert.equal(statuses.filter(status => status !== 429).length, 5);
});
