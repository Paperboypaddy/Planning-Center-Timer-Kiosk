'use strict';

// Simulates the display and Planning Center while exercising the real kiosk API.
// All listeners use loopback and all credentials and service data are synthetic.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { once, EventEmitter } = require('node:events');
const { createApp } = require('../../server/app');
const { loadConfig } = require('../../server/config');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-timer-mobile-test-'));
  const fixture = file => path.resolve(__dirname, '../test/fixtures', file);
  process.env.KIOSK_CERT = fixture('kiosk1-cert.pem');
  process.env.KIOSK_PCO_API_KEY = 'synthetic-token';
  const start = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const pco = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    let data;
    switch (route) {
      case '/folders': data = []; break;
      case '/service_types': data = [{ id: '11', attributes: { name: 'Sunday service' } }]; break;
      case '/service_types/11/plans': data = [{ id: '12', attributes: { short_dates: 'Test plan', sort_date: start } }]; break;
      case '/service_types/11/plans/12/plan_times': data = [{ id: 't1', attributes: { starts_at: start, time_type: 'service' } }]; break;
      case '/service_types/11/plans/12/items': data = [
        { id: 'a', attributes: { title: 'Welcome', sequence: 1, length: 60 } },
        { id: 'b', attributes: { title: 'Message', sequence: 2, length: 300 } },
      ]; break;
      default: res.writeHead(404); return res.end();
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data }));
  }).listen(0, '127.0.0.1');
  await once(pco, 'listening');
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${pco.address().port}`;
  const configPath = path.join(dir, 'config.json');
  const kiosk = new EventEmitter();
  kiosk.connected = true;
  kiosk.navigate = async () => {};
  const { app } = createApp({ config: loadConfig(configPath), configPath, kiosk,
    cec: { isAvailable: () => false }, wifi: { isAvailable: () => false } });
  const display = app.listen(0, '127.0.0.1');
  await once(display, 'listening');
  // Preconfigure only this isolated fixture for the existing second-phone
  // emoji pairing scenario. Fresh QR setup has its own contract tests.
  const created = await fetch(`http://127.0.0.1:${display.address().port}/api/auth/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'simulator-admin', password: 'synthetic-password' }),
  });
  if (!created.ok) throw Error('Synthetic account setup failed');
  // The display reads the pairing sequence as it would on a local kiosk.
  const ticker = setInterval(() => fetch(`http://127.0.0.1:${display.address().port}/api/pairing/display`).catch(() => {}), 100);
  const server = https.createServer({ cert: fs.readFileSync(process.env.KIOSK_CERT), key: fs.readFileSync(fixture('kiosk1-key.pem')) }, (req, res) => {
    // Simulate the trusted local TLS proxy's LAN address so auth is enforced
    // even when the simulator reaches the host over loopback or adb reverse.
    req.headers['x-forwarded-for'] = '192.0.2.1';
    app(req, res);
  }).listen(Number(process.env.TIMER_SMOKE_PORT || 18443), '127.0.0.1');
  await once(server, 'listening');
  console.log(`Synthetic kiosk ready: https://127.0.0.1:${server.address().port}`);
  console.log(`Synthetic display ready: http://127.0.0.1:${display.address().port}`);
  function stop() {
    clearInterval(ticker);
    server.close(); display.close(); pco.close();
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  }
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
main().catch(error => { console.error(error.message); process.exit(1); });
