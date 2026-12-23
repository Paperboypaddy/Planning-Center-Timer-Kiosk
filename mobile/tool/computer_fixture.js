'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const { once, EventEmitter } = require('node:events');
const { createApp } = require('../../server/app');
const { loadConfig } = require('../../server/config');
const { startMockPco } = require('../../test/helpers/mock-pco');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-cross-client-'));
  const configPath = path.join(dir, 'config.json');
  const mock = await startMockPco({ requiredAuth: 'synthetic-access' });
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + mock.port + '/services/v2';
  delete process.env.KIOSK_PCO_API_KEY;
  const fixture = name => path.resolve(__dirname, '../test/fixtures/kiosk1-' + name + '.pem');
  process.env.KIOSK_CERT = fixture('cert');
  const hotspot = process.argv.includes("--hotspot");
  const { app, pi } = createApp({ configPath, config: loadConfig(configPath),
    kiosk: Object.assign(new EventEmitter(), { connected: true, navigate: async () => {} }),
    piOptions: { enabled: hotspot, delay: fn => setImmediate(fn) },
    wifi: {
      isAvailable: () => hotspot,
      nmcli: async () => ({ ok: true, out: 'wifi:disconnected:' }),
      connectNetwork: async (ssid, password) => ({
        ok: ssid === 'Fixture Hall' && password === 'test-venue-password',
      }),
    }, cec: { isAvailable: () => false },
    setupOptions: { tokens: {
      exchange: values => values.code === 'synthetic-code' ? {
        access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600,
      } : null,
      revoke() {},
    } },
  });
  await pi.start();
  const phone = https.createServer({ cert: fs.readFileSync(fixture('cert')), key: fs.readFileSync(fixture('key')) },
    (req, res) => { req.headers['x-forwarded-for'] = '192.0.2.33'; app(req, res); });
  phone.listen(0, '127.0.0.1');
  await once(phone, 'listening');
  const display = app.listen(0, '127.0.0.1');
  await once(display, 'listening');
  // Pass only loopback ports to the test. The locator stays on the display connection.
  console.log(JSON.stringify({ display: display.address().port, phone: phone.address().port }));
  process.stdin.resume();
  process.stdin.once('end', () => {
    display.close(); phone.close(); mock.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
}
run().catch(() => process.exit(1));
