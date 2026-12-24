'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');
const { waitFor, quietLogger } = require('./helpers/util');

async function startApp() {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-int-')), 'config.json');
  const config = loadConfig(configPath);
  const { app } = createApp({ config, configPath, logger: quietLogger });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    config,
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
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('services CRUD and deselect', async () => {
  const appCtx = await startApp();

  try {
    let state = await appCtx.get('/api/state');
    assert.equal(state.services.length, 0);
    // Add a service
    let res = await appCtx.send('/api/services', 'POST', { name: 'Sunday 9am', serviceId: '90197325' });
    assert.equal(res.status, 201);
    const service = (await res.json()).service;
    assert.ok(service.id);

    // Update the service
    res = await appCtx.send(`/api/services/${service.id}`, 'PUT', { name: 'Sunday 11am' });
    assert.equal(res.status, 200);
    state = await appCtx.get('/api/state');
    assert.equal(state.services[0].name, 'Sunday 11am');

    // Deselect -> back to idle page
    res = await appCtx.send('/api/deselect', 'POST');
    assert.equal(res.status, 200);
    state = await appCtx.get('/api/state');
    assert.equal(state.activeServiceId, null);

    // Delete the service
    res = await appCtx.send('/api/services/remove', 'POST', { id: service.id });
    assert.equal(res.status, 200);
    state = await appCtx.get('/api/state');
    assert.equal(state.services.length, 0);

    // Validation
    res = await appCtx.send('/api/services', 'POST', { name: 'x', serviceId: '  ' });
    assert.equal(res.status, 400);
  } finally {
    await appCtx.close();
  }
});
