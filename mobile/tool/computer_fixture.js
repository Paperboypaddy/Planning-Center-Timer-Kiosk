'use strict';

// A kiosk for computer_contract_test.dart: the bundled host behind real TLS,
// with synthetic Planning Center data. --hotspot starts in Wi-Fi setup and --tv
// runs the Apple TV and Android TV host.
const { createKiosk, certificate, listen } = require('../../test/helpers/kiosk');
const { startMockPco } = require('../../test/helpers/mock-pco');
const { tvFixture } = require('../../test/helpers/tv-fixture');

// Who signs in with each synthetic code. The first one connects the kiosk.
const people = {
  'synthetic-code': {},
  'member-code': { sub: '502', name: 'Robin Example' },
  'stranger-code': { sub: '503', organization_id: 78 },
};

function tvHost() {
  const runtime = tvFixture(certificate()).boot();
  return {
    dispatch: async message => JSON.parse(await runtime.serviceTimerDispatch(JSON.stringify(message))),
    display: addresses => JSON.parse(runtime.serviceTimerDisplay(JSON.stringify(addresses))),
  };
}

function computerHost(mock, hotspot) {
  return createKiosk({ people, pcoBase: `http://127.0.0.1:${mock.port}/services/v2`, device: { wifi: hotspot, hotspot },
    commands: {
      'wifi-devices': () => ({ ok: true, out: 'wifi:disconnected:' }),
      'wifi-connect': ({ ssid, password }) => ({ ok: ssid === 'Fixture Hall' && password === 'test-venue-password' }),
    } }).boot();
}

async function run() {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access' });
  const hotspot = process.argv.includes('--hotspot');
  const host = process.argv.includes('--tv') ? tvHost() : computerHost(mock, hotspot);
  while (hotspot && !host.display().wifi) await new Promise(resolve => setTimeout(resolve, 10));
  const server = await listen(host);
  // Pass only loopback ports to the test. The locator stays on the display connection.
  console.log(JSON.stringify({ display: server.port, phone: server.httpsPort }));
  process.stdin.resume();
  process.stdin.once('end', () => process.exit(0));
}
run().catch(() => process.exit(1));
