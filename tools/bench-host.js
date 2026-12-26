'use strict';

// Run from either checkout after npm ci. No device, credentials or network.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');
const { nativeCalls } = require(path.resolve('test/helpers/kiosk.js'));

function build() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-host-'));
  try {
    const file = path.join(dir, 'host.js');
    let script;
    for (const platform of [[], ['linux']]) {
      execFileSync(process.execPath, ['tv-host/build.js', file, ...platform]);
      const source = fs.readFileSync(file);
      console.log(platform[0] || 'portable', source.length, 'bytes,', gzipSync(source).length, 'gzip');
      if (platform.length) script = new vm.Script(source.toString());
    }
    return script;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function benchmark() {
  console.log(process.version, process.platform, process.arch);
  const script = build();
  const tokens = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, '0'));
  const nativeDisplays = tokens.map((token, i) => ({
    id: String(i), name: 'TV ' + i, tokenHash: createHash('sha256').update(token).digest('hex'),
  }));
  const storage = new Map([
    ['host.config', { nativeDisplays, admin: { username: 'fixture', passwordHash: 'synthetic' } }],
    ['host.timer.json', JSON.stringify({ items: [{ title: 'Welcome', seconds: 60 }], index: 0, remaining: 60000 })],
  ]);
  let hashes = 0, scans = 0;
  const native = nativeCalls({ storage, identity: 'fixture', other(method) {
    if (method === 'device') return {};
    if (method === 'uptime') return 0;
    if (method === 'addresses') { scans++; return [{ device: 'eth0', url: 'https://192.0.2.4' }]; }
    assert.fail(method);
  } });
  const ctx = vm.createContext({ TVNative: { call(method, args) {
    if (method === 'sha256Hex') hashes++;
    return native(method, args);
  } } });
  script.runInContext(ctx);
  const requests = tokens.map(token => JSON.stringify({
    method: 'GET', path: '/api/tv-display/snapshot', headers: { authorization: 'Bearer ' + token },
  }));
  // 50 polls for each TV, including dispatch and JSON across the fake bridge.
  const samples = [];
  for (let round = 0; round < 10; round++) {
    hashes = scans = 0;
    const start = performance.now();
    for (let i = 0; i < 1000; i++) {
      const reply = JSON.parse(await ctx.serviceTimerDispatch(requests[i % 20]));
      assert.equal(reply.status, 200);
      assert.equal(reply.body.title, 'Welcome');
      assert.equal(reply.body.display, 'TV ' + i % 20);
    }
    if (round) samples.push(performance.now() - start);
  }
  console.log('1,000 Linux snapshot requests:', hashes, 'native hashes,', scans, 'address reads,',
    samples.sort((a, b) => a - b)[4].toFixed(2), 'ms (median)');
}

benchmark().catch(error => { console.error(error); process.exitCode = 1; });
