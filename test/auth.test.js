'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSession, destroySession, getSession, loginLockedOut, loginRetryAfter, recordLoginFailure, requireRole, sessionToken } = require('../server/auth');

test('sessions create, retrieve, and destroy', () => {
  const token = createSession('admin');
  assert.ok(token);
  assert.equal(getSession(token).username, 'admin');
  destroySession(token);
  assert.equal(getSession(token), null);
});

test('sessionToken parses the kiosk_session cookie', () => {
  assert.equal(sessionToken({ headers: { cookie: 'other=1; kiosk_session=abc123; x=2' } }), 'abc123');
  assert.equal(sessionToken({ headers: {} }), undefined);
});

test('new routes are for administrators until a role is given them', () => {
  const allowed = (role, method, path) => {
    let passed = false, status = 200;
    requireRole({ actor: role && { role }, method, path }, { status(code) { status = code; return this; }, json() {} }, () => { passed = true; });
    return passed || status;
  };
  assert.equal(allowed('admin', 'POST', '/anything/new'), true);
  assert.equal(allowed('operator', 'POST', '/timer'), true);
  assert.equal(allowed('viewer', 'POST', '/timer'), 403);
  assert.equal(allowed('viewer', 'GET', '/timer'), true);
  for (const role of ['operator', 'viewer', undefined]) {
    for (const path of ['/settings', '/tv/on', '/wifi/connect', '/network/join', '/update', '/operators/password']) assert.equal(allowed(role, 'POST', path), 403);
    for (const path of ['/operators', '/wifi/networks', '/network', '/update/status']) assert.equal(allowed(role, 'GET', path), 403);
  }
});

test('login failure limiter locks out after too many attempts', () => {
  const ip = '10.0.0.9';
  for (let i = 0; i < 4; i += 1) assert.equal(recordLoginFailure(ip), false, `attempt ${i + 1} under the limit`);
  assert.equal(loginLockedOut(ip), false, 'not yet at the limit');
  assert.equal(recordLoginFailure(ip), true, '5th failure reaches the limit');
  assert.ok(loginLockedOut(ip));
  assert.ok(loginRetryAfter(ip) >= 1);
  assert.equal(loginLockedOut('192.168.1.5'), false, 'other IPs unaffected');
});
