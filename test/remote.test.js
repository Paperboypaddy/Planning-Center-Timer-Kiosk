'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../server/config');
const { KioskDriver } = require('../server/kiosk');
const { createApp } = require('../server/app');
const { startMockCdp } = require('./helpers/mock-cdp');
const { waitFor, quietLogger } = require('./helpers/util');

const IDLE = 'http://127.0.0.1:3999/nowplaying';
const LOGIN_URL = 'https://login.planningcenteronline.com/';

async function startApp(mockPort) {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-remote-')), 'config.json');
  const config = loadConfig(configPath);
  const kiosk = new KioskDriver({ host: '127.0.0.1', port: mockPort, idleUrl: IDLE, reconnectMs: 100 });
  const { app } = createApp({ config, kiosk, configPath, idleUrl: IDLE, logger: quietLogger });
  kiosk.start();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    kiosk,
    base,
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

test('retired remote and Live controls cannot navigate the display', async () => {
  const mock = await startMockCdp({ url: IDLE });
  const ctx = await startApp(mock.port);
  try {
    for (const route of ['remote/start','select','kiosk/settings/apply','kiosk/countdown','kiosk/display-type']) {
      const response = await ctx.send('/api/' + route, 'POST', { url: LOGIN_URL });
      assert.equal(response.status, 404);
    }
    assert.ok(mock.navigateLog.every(url => url === IDLE));
  } finally {
    await ctx.close();
    await mock.close();
  }
});
