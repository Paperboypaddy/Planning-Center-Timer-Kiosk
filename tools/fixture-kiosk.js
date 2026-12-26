'use strict';

// A complete kiosk with synthetic accounts, plans and tokens. It runs the host
// that the Linux app embeds, and nothing leaves this computer. Use it to try a
// phone, TV or remote app by hand:
//   node tools/fixture-kiosk.js [port] [httpsPort]
// Phones and TVs connect to the HTTPS port. The other port answers as the
// kiosk's own window: /api/display is what its screen shows.
const { startMockPco } = require('../test/helpers/mock-pco');
const { createKiosk, listen } = require('../test/helpers/kiosk');

async function startFixtureKiosk({ port = 0, httpsPort = 0 } = {}) {
  const started = Date.now();
  const inMinutes = minutes => new Date(started + minutes * 60000).toISOString();
  const mock = await startMockPco({ requiredAuth: 'synthetic-access', schedule: {
    '90197325': { rehearsalAt: inMinutes(-0.5), startsAt: inMinutes(2), items: [
      { title: 'Welcome and announcements', length: 180 }, { title: 'Worship', length: 1200 },
      { title: 'Message', length: 2100 }, { title: 'Closing song', length: 300 },
    ] },
    '90197331': { startsAt: inMinutes(120), items: [
      { title: 'Doors open', length: 90, service_position: 'pre' }, { title: 'Opening song', length: 240 },
      { title: 'Reading', length: 120 }, { title: 'Walk out', length: 60, service_position: 'post' },
    ] },
    '90211110': { startsAt: inMinutes(15), items: [
      { title: 'Sound check', length: 45 }, { title: 'Change microphones', length: 0 },
      { title: 'Choir rehearsal', length: 180 },
    ] },
    '90444444': { startsAt: inMinutes(30), items: [
      { title: 'Guest speaker', length: 600 }, { title: 'Questions', length: 300 },
    ] },
  } });
  const kiosk = createKiosk({ pcoBase: `http://127.0.0.1:${mock.port}/services/v2` }).boot();
  const server = await listen(kiosk, { port, httpsPort });
  return { base: `http://127.0.0.1:${server.port}`, address: `https://127.0.0.1:${server.httpsPort}`,
    async close() { await server.close(); await mock.close(); } };
}

module.exports = { startFixtureKiosk };

if (require.main === module) {
  startFixtureKiosk({ port: Number(process.argv[2] || 0), httpsPort: Number(process.argv[3] || 0) })
    .then(({ base, address }) => console.log(`Phones: ${address}\nScreen: ${base}/api/display`));
}
