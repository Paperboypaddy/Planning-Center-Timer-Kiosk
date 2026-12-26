'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk, setupToken } = require('./helpers/kiosk');

const owner = { username: 'owner', password: 'synthetic-owner' };
const cookie = reply => reply.headers['Set-Cookie'].split(';')[0];
const withCookie = value => ({ headers: { cookie: value } });

test('kiosk passwords require eight characters and fit in 72 UTF-8 bytes', async () => {
  const kiosk = createKiosk().boot();
  const tooShort = 'a'.repeat(7), maxBytes = 'é'.repeat(36);
  const invalid = [tooShort, '🐢'.repeat(7), maxBytes + 'x'];
  for (const password of invalid) {
    assert.equal((await kiosk.local('auth/setup', { username: owner.username, password })).status, 400);
  }
  assert.equal((await kiosk.local('auth/setup', { username: owner.username, password: tooShort + 'b' })).status, 200);
  const add = password => kiosk.local('operators', { username: 'desk', role: 'operator', password });
  for (const password of invalid) assert.equal((await add(password)).status, 400);
  assert.equal((await add(maxBytes)).status, 200);
  assert.equal((await kiosk.phone()('auth/login', { username: 'desk', password: maxBytes })).status, 200);
});

for (const role of ['viewer', 'operator', 'admin']) test(`${role} can sign out just this device`, async () => {
  const kiosk = createKiosk().boot();
  const account = { username: role, password: 'synthetic-password' };
  await kiosk.local('auth/setup', owner);
  await kiosk.local('operators', { ...account, role });
  const phone = kiosk.phone(), other = kiosk.phone();
  const login = await phone('auth/login', account);
  assert.equal(login.data.account.role, role);
  assert.equal((await other('auth/login', account)).status, 200);
  const logout = await phone('auth/logout', {});
  assert.equal(logout.status, 200);
  for (const reply of [login, logout]) {
    const attributes = reply.headers['Set-Cookie'].split('; ');
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(attributes.includes(flag), flag);
  }
  assert.equal(cookie(logout), 'kiosk_session=');
  assert.match(logout.headers['Set-Cookie'], /Max-Age=0/);
  assert.equal((await phone('timer', undefined, withCookie(cookie(login)))).status, 401);
  assert.equal((await other('timer')).status, 200);
});

test('a kiosk administrator cannot demote or remove their own account', async () => {
  const kiosk = createKiosk().boot();
  const primary = kiosk.phone(), other = kiosk.phone();
  const account = { username: 'desk', password: 'synthetic-desk', role: 'admin' };
  await primary('auth/setup', { ...owner, setupToken: setupToken(kiosk) });
  await primary('operators', account);
  assert.equal((await other('auth/login', account)).status, 200);
  const { username } = account;
  assert.equal((await other('operators', { username, role: 'viewer' })).status, 400);
  assert.equal((await other('operators/remove', { username })).status, 400);
  assert.equal((await other('operators')).status, 200);
  assert.equal((await primary('operators/remove', { username })).status, 200);
  assert.equal((await other('operators')).status, 401);
});

test('a session expires exactly 24 hours after setup even with recent activity', async () => {
  let now = Date.now();
  const kiosk = createKiosk({ now: () => now }).boot();
  const phone = kiosk.phone();
  assert.equal((await phone('auth/setup', { ...owner, setupToken: setupToken(kiosk) })).status, 200);
  now += 86_400_000 - 1;
  assert.equal((await phone('timer')).status, 200);
  now += 1;
  assert.equal((await phone('timer')).status, 401);
  assert.equal((await phone('auth/status')).data.authenticated, false);
});

test('changing the primary password keeps a same-named Planning Center administrator signed in as themselves', async () => {
  const kiosk = createKiosk({ config: { church: { id: '77', admins: ['501'] } },
    people: { sample: { sub: '501', name: owner.username } } }).boot();
  const primary = kiosk.phone(), member = kiosk.phone();
  await primary('auth/setup', { ...owner, setupToken: setupToken(kiosk) });
  const state = new URL((await member('auth/planning-center/start', {})).data.url).searchParams.get('state');
  const login = await member('auth/planning-center/finish', { code: 'sample', state });
  assert.deepEqual(login.data.account, { username: owner.username, role: 'admin', planningCenter: true });
  const changed = await member('operators/password', { currentPassword: owner.password, newPassword: 'synthetic-new' });
  assert.equal(changed.status, 200);
  assert.equal((await primary('timer')).status, 401);
  assert.deepEqual((await member('auth/status')).data.account, login.data.account);
});

test('five failed logins block a phone for the rest of the minute, and a restart clears counters and sessions', async () => {
  let now = Date.now();
  const fixture = createKiosk({ now: () => now });
  const kiosk = fixture.boot(), phone = kiosk.phone();
  await kiosk.local('auth/setup', owner);
  async function failures(count) {
    for (let i = 0; i < count; i++) {
      assert.equal((await phone('auth/login', { ...owner, password: 'incorrect' })).status, 401);
    }
  }
  await failures(4);
  assert.equal((await phone('auth/login', owner)).status, 200);
  await failures(5);
  const blocked = await phone('auth/login', owner);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['Retry-After'], '60');
  now += 59_999;
  assert.equal((await phone('auth/login', owner)).headers['Retry-After'], '1');
  now += 1;
  const login = await phone('auth/login', owner);
  assert.equal(login.status, 200);
  await failures(5);
  assert.equal((await phone('auth/login', owner)).status, 429);
  const restarted = fixture.boot().phone();
  assert.equal((await restarted('timer', undefined, withCookie(cookie(login)))).status, 401);
  assert.equal((await restarted('auth/login', owner)).status, 200);
});

test('the last of 100 extra accounts can be edited and removed, ending all its sessions', async () => {
  const operators = Array.from({ length: 99 }, (_, i) => ({ username: 'viewer-' + i, role: 'viewer', passwordHash: 'unused' }));
  const fixture = createKiosk({ config: { operators } });
  const kiosk = fixture.boot(), admin = kiosk.phone();
  await admin('auth/setup', { ...owner, setupToken: setupToken(kiosk) });
  const account = { username: 'desk', role: 'operator', password: 'synthetic-desk' };
  const another = { ...account, username: 'other' };
  assert.equal((await admin('operators', account)).status, 200);
  assert.equal((await admin('operators', another)).status, 400);
  const first = kiosk.phone(), second = kiosk.phone();
  assert.equal((await first('auth/login', account)).status, 200);
  const changed = { ...account, password: 'synthetic-new' };
  assert.equal((await admin('operators', changed)).status, 200);
  assert.equal((await first('timer')).status, 401);
  assert.equal((await first('auth/login', account)).status, 401);
  for (const phone of [first, second]) assert.equal((await phone('auth/login', changed)).status, 200);
  assert.equal((await admin('operators/remove', { username: owner.username })).status, 404);
  assert.equal((await admin('operators/remove', { username: account.username })).status, 200);
  for (const phone of [first, second]) assert.equal((await phone('timer')).status, 401);
  assert.equal((await admin('operators', another)).status, 200);
  assert.equal(fixture.config().operators.length, 100);
  assert.equal((await fixture.boot().phone()('auth/login', changed)).status, 401);
});

test('correcting the kiosk clock neither signs a phone out nor extends its session', async () => {
  let now = Date.now(), ticks = 0;
  const kiosk = createKiosk({ now: () => now, elapsedMs: () => ticks }).boot();
  const phone = kiosk.phone();
  assert.equal((await phone('auth/setup', { ...owner, setupToken: setupToken(kiosk) })).status, 200);
  now += 3 * 86_400_000;
  assert.equal((await phone('timer')).status, 200);
  now -= 9 * 86_400_000;
  ticks = 86_400_000;
  assert.equal((await phone('timer')).status, 401);
});
