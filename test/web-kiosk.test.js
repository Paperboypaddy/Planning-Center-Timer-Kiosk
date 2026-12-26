'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { createKiosk, listen, certificate } = require('./helpers/kiosk');
const { pinnedKiosk } = require('../web/kiosk');

test('the browser remote takes a single HTTPS origin and a SHA-256 identity', () => {
  const pin = createHash('sha256').update(certificate()).digest('base64');
  for (const address of ['http://kiosk', 'https://a:b@kiosk', 'https://kiosk/path', 'https://kiosk/?x']) {
    assert.throws(() => pinnedKiosk(address, pin));
  }
  for (const invalid of ['', 'abc', pin + '!']) assert.throws(() => pinnedKiosk('https://kiosk', invalid));
  assert.equal(pinnedKiosk('https://[::1]:8443/', pin).address, 'https://[::1]:8443');
});

test('the browser remote checks the kiosk certificate before sending login or timer requests', async t => {
  const host = createKiosk();
  const kiosk = host.boot();
  const account = { username: 'Example', password: randomUUID() };
  await kiosk.local('auth/setup', account);
  let requests = 0;
  const server = await listen({ ...kiosk, dispatch(message) {
    requests++;
    return kiosk.dispatch(message);
  } });
  t.after(() => server.close());
  const address = 'https://127.0.0.1:' + server.httpsPort;
  const login = { method: 'POST', path: '/api/auth/login', body: account, headers: { 'content-type': 'application/json' } };
  const wrong = pinnedKiosk(address, '00'.repeat(32));
  await assert.rejects(wrong.dispatch(login), { code: 'certificate_changed' });
  assert.equal(requests, 0);
  const reply = await pinnedKiosk(address, host.fingerprint).dispatch(login);
  assert.equal(reply.status, 200);
  const cookie = reply.headers['Set-Cookie'].split(';')[0];
  const timer = { method: 'GET', path: '/api/timer', headers: { cookie } };
  await assert.rejects(wrong.dispatch(timer), { code: 'certificate_changed' });
  assert.equal(requests, 1);
  const hex = createHash('sha256').update(certificate()).digest('hex').match(/../g).join(':');
  const { body } = await pinnedKiosk(address, hex).dispatch(timer);
  assert.deepEqual(body.account, { username: account.username, role: 'admin' });
});
