'use strict';

// Simulates the display and Planning Center while exercising the real kiosk API.
// All listeners use loopback and all credentials and service data are synthetic.
const http = require('node:http');
const { once } = require('node:events');
const { createKiosk, listen } = require('../../test/helpers/kiosk');

async function main() {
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
  const kiosk = createKiosk({ device: { legacyKey: 'synthetic-token' }, pcoBase: `http://127.0.0.1:${pco.address().port}` }).boot();
  // Preconfigure only this isolated fixture for the existing second-phone
  // emoji pairing scenario. Fresh QR setup has its own contract tests.
  const created = await kiosk.local('auth/setup', { username: 'simulator-admin', password: 'synthetic-password' });
  if (created.status !== 200) throw Error('Synthetic account setup failed');
  const server = await listen(kiosk, { httpsPort: Number(process.env.TIMER_SMOKE_PORT || 18443) });
  // The kiosk screen polls its display state, which marks pairing symbols as shown.
  setInterval(() => kiosk.display([`https://127.0.0.1:${server.httpsPort}`]), 100);
  console.log(`Synthetic kiosk ready: https://127.0.0.1:${server.httpsPort}`);
  console.log(`Synthetic display ready: http://127.0.0.1:${server.port}`);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
main().catch(error => { console.error(error.message); process.exit(1); });
