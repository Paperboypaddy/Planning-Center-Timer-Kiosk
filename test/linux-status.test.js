'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawnSync } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createKiosk, listen } = require('./helpers/kiosk');

const check = path.join(__dirname, '../kiosk/status.sh');
const linux = { skip: process.platform !== 'linux' };
const withCurl = { skip: linux.skip || spawnSync('curl', ['--version']).status !== 0 };

// Substitute only systemd. Use curl and a real loopback HTTPS listener.
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-status-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'systemctl'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "is-active --quiet service-timer-kiosk.service") exit "$ACTIVE" ;;',
    '  "is-enabled --quiet service-timer-kiosk.service") exit "$ENABLED" ;;',
    '  *) echo unexpected > unexpected; exit 1 ;;',
    'esac', '',
  ].join('\n'), { mode: 0o700 });
  // Give the operator a command to use separately. The check itself never reads logs.
  for (const name of ['id', 'journalctl', 'sudo']) {
    fs.writeFileSync(path.join(cwd, name), '#!/bin/sh\necho unexpected > unexpected\nexit 1\n', { mode: 0o700 });
  }
  // A local curl configuration and proxy must have no effect.
  fs.writeFileSync(path.join(cwd, '.curlrc'), 'header = "X-Example: wrong"\n');
  return async (args, overrides = {}) => {
    const env = { PATH: cwd + ':' + process.env.PATH, HOME: cwd, ACTIVE: '0', ENABLED: '0',
      https_proxy: 'http://127.0.0.1:1', ...overrides };
    const result = await promisify(execFile)('bash', [check, ...args.map(String)], { cwd, env, timeout: 8000 })
      .then(output => ({ ...output, code: 0 }), error => error);
    assert.equal(fs.existsSync(path.join(cwd, 'unexpected')), false);
    return result;
  };
}

test('status reports first setup and a configured kiosk with no login or settings access', withCurl, async t => {
  const run = fixture(t);
  const kiosk = createKiosk().boot();
  const requests = [];
  const server = await listen({ ...kiosk, dispatch(request) {
    requests.push(request);
    return kiosk.dispatch(request);
  } });
  t.after(() => server.close());
  const first = await run([server.httpsPort]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /Create the first administrator/);
  await kiosk.local('auth/setup', { username: 'SyntheticUser', password: 'test-password' });
  const again = await run([server.httpsPort], { ENABLED: '1' });
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /administrator is set up/);
  assert.match(again.stderr, /enabled to start at boot/);
  assert.doesNotMatch(again.stdout, /SyntheticUser|test-password/);
  assert.equal(requests.length, 2);
  for (const { method, path, headers } of requests) {
    assert.equal(method, 'GET');
    assert.equal(path, '/api/auth/status');
    for (const key of ['cookie', 'authorization', 'x-example']) assert.equal(headers[key], undefined);
  }
});

test('status rejects an unexpected reply without printing it or following redirects', withCurl, async t => {
  const run = fixture(t);
  let status = 302;
  const seen = [];
  const server = await listen({ dispatch(request) {
    seen.push(request.path);
    return { status, headers: { Location: '/unexpected' }, body: { detail: 'private-response' } };
  } });
  t.after(() => server.close());
  for (status of [302, 200, 500]) {
    const result = await run([server.httpsPort]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Unexpected response/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-response/);
  }
  assert.deepEqual(seen, Array(3).fill('/api/auth/status'));
  const plain = await run([server.port]);
  assert.equal(plain.code, 1);
  assert.match(plain.stderr, /No local HTTPS reply/);
  assert.match(plain.stderr, /journalctl -b -u service-timer-kiosk\.service/);
  assert.ok(plain.stderr.includes('sudo journalctl -b "_UID=$(id -u kiosk)"'));
});

test('status stops for an inactive service or an invalid port and accepts only a port', linux, async t => {
  const run = fixture(t);
  assert.match((await run(['--help'])).stdout, /8443/);
  for (const args of [['hostname'], ['0'], ['080'], ['65536'], ['8443', '443']]) {
    assert.equal((await run(args)).code, 2);
  }
  const stopped = await run([], { ACTIVE: '3' });
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /systemctl status service-timer-kiosk.service/);
});
