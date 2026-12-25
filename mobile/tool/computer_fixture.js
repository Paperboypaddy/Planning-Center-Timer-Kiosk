'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const https = require('node:https');
const { once } = require('node:events');
const { createApp } = require('../../server/app');
const { loadConfig } = require('../../server/config');
const { startMockPco } = require('../../test/helpers/mock-pco');
const { idToken } = require('../../tv-host/qa-pco');

const sha = text => crypto.createHash('sha256').update(text).digest('base64url');
// Who signs in with each synthetic code. The first one connects the kiosk.
const people = {
  'synthetic-code': {},
  'member-code': { sub: '502', name: 'Robin Example' },
  'stranger-code': { sub: '503', organization_id: 78 },
};

function tvAdapter(dir, cert) {
  const { tvFixture } = require('../../test/helpers/tv-fixture');
  const runtime = tvFixture(dir, new crypto.X509Certificate(cert).raw).boot();
  const app = require('express')();
  app.use(require('express').json());
  app.use(async (req, res) => {
    try {
      const raw = JSON.stringify({ method: req.method, path: req.path, query: req.query,
        headers: req.headers, body: req.body, peer: 'fixture-phone' });
      const result = JSON.parse(await runtime.serviceTimerDispatch(raw));
      res.status(result.status).set(result.headers).json(result.body);
    } catch { res.sendStatus(500); }
  });
  const screen = require('express')();
  screen.get('/api/display', (_, res) =>
    res.json(JSON.parse(runtime.serviceTimerDisplay(JSON.stringify(['https://tv.local:8443'])))));
  return { app, screen };
}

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
    piOptions: { enabled: hotspot, delay: fn => setImmediate(fn) },
    wifi: {
      isAvailable: () => hotspot,
      nmcli: async () => ({ ok: true, out: 'wifi:disconnected:' }),
      connectNetwork: async (ssid, password) => ({
        ok: ssid === 'Fixture Hall' && password === 'test-venue-password',
      }),
    }, cec: { isAvailable: () => false },
    setupOptions: { tokens: {
      exchange: ({ code, code_verifier: verifier }) => people[code] ? {
        access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600,
        id_token: idToken(verifier, sha, people[code]),
      } : null,
      revoke() {},
    } },
  });
  await pi.start();
  const tv = process.argv.includes('--tv') ? tvAdapter(dir, fs.readFileSync(fixture('cert'))) : null;
  const phone = https.createServer({ cert: fs.readFileSync(fixture('cert')), key: fs.readFileSync(fixture('key')) },
    tv?.app || ((req, res) => { req.headers['x-forwarded-for'] = '192.0.2.33'; app(req, res); }));
  phone.listen(0, '127.0.0.1');
  await once(phone, 'listening');
  const display = (tv?.screen || app).listen(0, '127.0.0.1');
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
