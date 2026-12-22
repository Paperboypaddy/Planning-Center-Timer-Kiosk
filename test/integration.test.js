'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../server/config');
const { KioskDriver } = require('../server/kiosk');
const { createApp } = require('../server/app');
const { startMockCdp } = require('./helpers/mock-cdp');
const { waitFor, quietLogger } = require('./helpers/util');

const IDLE = 'http://127.0.0.1:3999/nowplaying';
const DEFAULT_TEMPLATE = '/timer.html?tv';

async function startApp(cdpPort) {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-int-')), 'config.json');
  const config = loadConfig(configPath);
  const kiosk = new KioskDriver({ host: '127.0.0.1', port: cdpPort, idleUrl: IDLE, reconnectMs: 100 });
  const { app } = createApp({ config, kiosk, configPath, idleUrl: IDLE, logger: quietLogger });
  kiosk.start();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    config,
    kiosk,
    configPath,
    base,
    get: (p) => fetch(base + p).then((r) => r.json()),
    send: (p, method, body) =>
      fetch(base + p, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }),
    close: () => {
      kiosk.stop();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('services CRUD and local idle screen', async () => {
  const mock = await startMockCdp({ url: IDLE });
  const appCtx = await startApp(mock.port);

  try {
    let state = await appCtx.get('/api/state');
    assert.equal(state.services.length, 0);
    assert.equal(state.urlTemplate, DEFAULT_TEMPLATE);
    // Add a service
    let res = await appCtx.send('/api/services', 'POST', { name: 'Sunday 9am', serviceId: '90197325' });
    assert.equal(res.status, 201);
    const service = (await res.json()).service;
    assert.ok(service.id);

    // Update the service
    res = await appCtx.send(`/api/services/${service.id}`, 'PUT', { name: 'Sunday 11am', displayType: 'countdown' });
    assert.equal(res.status, 200);
    state = await appCtx.get('/api/state');
    assert.equal(state.services[0].name, 'Sunday 11am');
    assert.equal(state.services[0].displayType, 'countdown');

    // Deselect -> back to idle page
    res = await appCtx.send('/api/deselect', 'POST');
    assert.equal(res.status, 200);
    assert.equal(await appCtx.kiosk.currentUrl(), IDLE);
    state = await appCtx.get('/api/state');
    assert.equal(state.activeServiceId, null);

    // Delete the service
    res = await appCtx.send(`/api/services/${service.id}`, 'DELETE');
    assert.equal(res.status, 200);
    state = await appCtx.get('/api/state');
    assert.equal(state.services.length, 0);

    // Validation
    res = await appCtx.send('/api/services', 'POST', { name: 'x', serviceId: '  ' });
    assert.equal(res.status, 400);
  } finally {
    await appCtx.close();
    await mock.close();
  }
});

test('pairing code uses the first ten bytes of the leaf certificate SHA-256 fingerprint', async t => {
  const { pairingCode } = require('../server/app');
  const { X509Certificate, createHash } = require('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairing-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'public.pem');
  assert.equal(pairingCode(file), null);
  fs.writeFileSync(file, 'invalid');
  assert.equal(pairingCode(file), null);
  const { cert } = await require('selfsigned').generate([{ name:'commonName', value:'test.local' }]);
  fs.writeFileSync(file, cert);
  const digest = createHash('sha256').update(new X509Certificate(cert).raw).digest('hex');
  assert.equal(pairingCode(file), digest.slice(0,20).toUpperCase().match(/.{4}/g).join(' '));
});
