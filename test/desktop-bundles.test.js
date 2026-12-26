'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { certificate, nativeCalls } = require('./helpers/kiosk');

for (const platform of ['linux', 'windows']) {
  test(`${platform} release bundle leaves synthetic responses out`, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-bundles-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const output = path.join(dir, 'host.js');
    const args = [require.resolve('../tv-host/build'), output];
    if (platform === 'linux') args.push('linux');
    execFileSync(process.execPath, args);
    const qa = fs.readFileSync(output, 'utf8');
    execFileSync(process.execPath, [...args, '--release']);
    const release = fs.readFileSync(output, 'utf8');
    for (const marker of ['fixture-code', 'Sam Example', 'Sample rehearsal']) {
      assert.ok(qa.includes(marker), marker);
      assert.ok(!release.includes(marker), marker);
    }
    const call = nativeCalls({ storage: new Map(), identity: certificate(), other: method => {
      if (method === 'device') return { setup: null, wifi: false };
      if (method === 'uptime') return 0;
      if (method === 'addresses') return [];
      throw new Error('Unexpected call ' + method);
    } });
    const context = vm.createContext({ TVNative: { call }, TVNativeDesktop: true, TVNativeDemo: true });
    vm.runInContext(release, context);
    assert.equal(context.serviceTimerDemoAction, undefined);
    assert.equal(typeof context.serviceTimerTick === 'function', platform === 'linux');
    const request = JSON.stringify({ method: 'GET', path: '/api/state', headers: {}, peer: '192.0.2.1' });
    assert.equal(JSON.parse(await context.serviceTimerDispatch(request)).status, 401);
    assert.equal(JSON.parse(await context.serviceTimerDispatchLocal(request)).status, 200);
  });
}
