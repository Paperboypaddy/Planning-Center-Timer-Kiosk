'use strict';

// A complete computer kiosk with synthetic accounts, plans and tokens. Nothing
// leaves this computer. Run it to work on the screens by hand:
//   node tools/fixture-kiosk.js [port]
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');
const { startMockPco } = require('../test/helpers/mock-pco');

async function startFixtureKiosk({ port = 0, hotspot = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-timer-fixture-'));
  const configPath = path.join(dir, 'config.json');
  const mock = await startMockPco({ requiredAuth: 'synthetic-access', items: [
    { title: 'Welcome and announcements', length: 180 }, { title: 'Worship', length: 1200 },
    { title: 'Message', length: 2100 }, { title: 'Closing song', length: 300 }] });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  process.env.KIOSK_CERT = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  delete process.env.KIOSK_PCO_API_KEY;
  const { app, pi } = createApp({ config: loadConfig(configPath), configPath,
    piOptions: { enabled: hotspot }, cec: { isAvailable: () => false },
    wifi: { isAvailable: () => hotspot, nmcli: async () => ({ ok: true, out: 'wifi:disconnected:' }) },
    setupOptions: { tokens: {
      exchange: () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600 }),
      refresh() { throw new Error('unexpected refresh'); }, revoke() {},
    } } });
  await pi.start();
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.close(); server.closeAllConnections();
      await mock.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { startFixtureKiosk };

if (require.main === module) {
  startFixtureKiosk({ port: Number(process.argv[2] || 0) }).then(({ base }) => console.log(base + '/kiosk'));
}
