'use strict';

// A kiosk for computer_contract_test.dart: the bundled host behind real TLS,
// with synthetic Planning Center data. --bluetooth and --hotspot start a Linux
// kiosk that has no network yet, --headless one without a screen, and --tv runs
// the Apple TV and Android TV host.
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

const computerHost = (mock, options) =>
  createKiosk({ people, pcoBase: `http://127.0.0.1:${mock.port}/services/v2`, ...options }).boot();

// A kiosk without a network, with stand-ins for its radios. `beside` answers a
// phone next to it and `host` one on the building's network.
async function offlineHost(mock, { bluetooth, headless }) {
  const radio = { addresses: [], uptime: 0, bluetooth };
  const kiosk = computerHost(mock, { radio, device: { wifi: true, setup: 'auto', headless }, commands: {
    'wifi-devices': () => ({ ok: true, out: 'wifi:disconnected::wlan0\n' }),
    'wifi-list': () => ({ ok: true, out: ' :Fixture Hall:80:WPA2\n :Guests:40:\n' }),
    'wifi-current': () => ({ ok: true, out: '*:Fixture Hall\n' }),
    'wifi-connect': ({ ssid, password }) => {
      if (ssid !== 'Fixture Hall' || password !== 'test-venue-password') return { ok: false, error: 'Wrong Wi-Fi password.' };
      radio.addresses = [{ device: 'wlan0', address: '192.0.2.4', prefix: 24 }];
      return { ok: true };
    },
  } });
  const pass = async ms => { radio.uptime += ms; await kiosk.watch(); };
  while (!kiosk.display().network.code) await pass(5000);
  setInterval(() => void pass(250), 250);
  const from = (peer, via) => ({ display: () => kiosk.display(), local: kiosk.local, dispatch: message => {
    if (via) radio.phone = true;
    return kiosk.dispatch({ ...message, peer, via });
  } });
  return { host: from('192.0.2.30'), beside: await listen(bluetooth ? from('bluetooth', 'bluetooth') : from('10.42.0.20')) };
}

async function run() {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access' });
  const has = name => process.argv.includes(name);
  const bluetooth = has('--bluetooth');
  const { host, beside } = bluetooth || has('--hotspot') ? await offlineHost(mock, { bluetooth, headless: has('--headless') })
    : { host: has('--tv') ? tvHost() : computerHost(mock) };
  const server = await listen(host);
  // Pass only loopback ports to the test. The locator stays on the display connection.
  console.log(JSON.stringify({ display: server.port, phone: server.httpsPort, beside: beside?.httpsPort }));
  process.stdin.resume();
  process.stdin.once('end', () => process.exit(0));
}
run().catch(() => process.exit(1));
