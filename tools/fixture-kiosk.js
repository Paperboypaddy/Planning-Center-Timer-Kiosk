'use strict';

// A complete computer kiosk with synthetic accounts, plans and tokens. Nothing
// leaves this computer. Run it to work on the screens by hand:
//   node tools/fixture-kiosk.js [port] [httpsPort]
// The HTTPS port lets a TV or phone simulator connect as it would on a network.
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');
const { startMockPco } = require('../test/helpers/mock-pco');
const { idToken } = require('../tv-host/qa-pco');

async function startFixtureKiosk({ port = 0, httpsPort, hotspot = false } = {}) {
  if (httpsPort) process.env.KIOSK_PANEL_PORT = String(httpsPort);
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
      exchange: ({ code_verifier: verifier }) => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600,
        id_token: idToken(verifier, text => crypto.createHash('sha256').update(text).digest('base64url'), { organization_name: 'Example Church' }) }),
      refresh() { throw new Error('unexpected refresh'); }, revoke() {},
    } } });
  await pi.start();
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const secure = httpsPort && https.createServer({ cert: fs.readFileSync(process.env.KIOSK_CERT),
    key: fs.readFileSync(process.env.KIOSK_CERT.replace('-cert', '-key')) }, app).listen(httpsPort, '127.0.0.1');
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      for (const open of [server, secure]) if (open) { open.close(); open.closeAllConnections(); }
      await mock.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { startFixtureKiosk };

if (require.main === module) {
  startFixtureKiosk({ port: Number(process.argv[2] || 0), httpsPort: Number(process.argv[3] || 0) }).then(({ base }) => console.log(base + '/kiosk'));
}
