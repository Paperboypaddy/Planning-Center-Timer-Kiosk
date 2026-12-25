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
  const mock = await startMockPco({ requiredAuth: 'synthetic-access', items: [
    { title: 'Welcome and announcements', length: 180 }, { title: 'Worship', length: 1200 },
    { title: 'Message', length: 2100 }, { title: 'Closing song', length: 300 }] });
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
