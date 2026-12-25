'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { certificate, createKiosk, symbols } = require('./helpers/kiosk');

test('every platform derives the same symbols', () => {
  assert.equal(symbols(Buffer.from('certificate'), Buffer.alloc(32, 7)), '🦊 🎩 🍇 🍉 🍩');
});

test('only the kiosk screen shows the symbols, and matching, cancel and expiry clear them', async () => {
  let clock = Date.now();
  const kiosk = createKiosk({ now: () => clock }).boot();
  const phone = kiosk.phone();
  const start = () => phone('pairing/start', {});
  const finish = (id, confirm) => phone('pairing/finish', { id, confirm });
  assert.equal((await start()).status, 409, 'a new kiosk is set up with its code instead');
  await kiosk.local('auth/setup', { username: 'owner', password: 'synthetic-password' });

  const first = (await start()).data;
  assert.equal(first.emojis, undefined);
  assert.equal((await start()).status, 409);
  assert.equal((await finish(first.id, true)).status, 409, 'nobody has seen the symbols yet');
  clock += 5000;
  const seen = (await start()).data;
  const shown = kiosk.display().symbols;
  assert.equal(new Set(shown.split(' ')).size, 5);
  assert.equal(shown, symbols(certificate(), Buffer.from(seen.nonce, 'base64')));
  assert.equal((await finish('wrong', true)).status, 409);
  assert.equal((await finish(seen.id, true)).status, 200);
  assert.equal(kiosk.display().symbols, null);
  assert.equal((await start()).status, 429);

  clock += 5000;
  const next = (await start()).data;
  assert.notEqual(next.nonce, first.nonce);
  assert.equal((await finish(next.id, false)).status, 200);
  assert.equal(kiosk.display().symbols, null);
  clock += 5000;
  const last = (await start()).data;
  clock += 30000;
  assert.equal(kiosk.display().symbols, null);
  assert.equal((await finish(last.id, true)).status, 409);
});
