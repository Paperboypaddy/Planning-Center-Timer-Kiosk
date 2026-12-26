'use strict';

// A NixOS host may use Cage for setup and then run without a local screen.
// Both services use the same state directory. Use only the synthetic bundle.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

test('a TV enrolled on the setup screen can be the only screen after a headless restart', async () => {
  const owner = { username: 'owner', password: 'synthetic-password' };
  const first = createKiosk({ device: { headless: false, setup: 'off' } });
  const screen = first.boot();
  assert.equal((await screen.local('auth/setup', owner)).status, 200);
  const { data: invite } = await screen.local('displays/enroll', { name: 'Hall' });
  const { data: tv, status } = await screen.phone()('tv-display/enroll', { code: invite.code });
  assert.equal(status, 200);

  // No local display call can supply an address or read the pairing prompts.
  const next = createKiosk({ device: { headless: true, setup: 'off' }, config: first.config() });
  const host = next.boot();
  await host.watch();
  const remote = host.phone();
  assert.equal((await remote('auth/login', owner)).status, 200);
  assert.equal((await remote('state')).data.kiosk.connected, false);
  const { data: picture } = await host.phone()('tv-display/snapshot', undefined, {
    headers: { authorization: 'Bearer ' + tv.token },
  });
  assert.equal(picture.display, 'Hall');
  assert.equal(picture.setupRequired, false);
  assert.ok(picture.qr.rows.length > 0);
  assert.equal((await remote('state')).data.kiosk.connected, true);
  assert.deepEqual((await remote('displays')).data.displays, [{ id: tv.id, name: 'Hall', connected: true }]);
});

test('a new wired headless host can use Bluetooth to create its administrator without changing Wi-Fi', async () => {
  const fixture = createKiosk({
    device: { headless: true, wifi: false, setup: 'auto' },
    radio: { bluetooth: true, uptime: 0, addresses: [{ device: 'eth0', address: '192.0.2.8', prefix: 24 }] },
  });
  const host = fixture.boot();
  await host.watch();
  const nearby = host.phone('bluetooth', 'bluetooth');
  const lan = host.phone();
  assert.equal((await lan('auth/status')).data.setupTokenRequired, true);
  assert.equal((await nearby('auth/status')).data.nearbySetup, true);
  const { data: network } = await nearby('network');
  assert.equal(network.online, true);
  assert.deepEqual(network.addresses, ['https://192.0.2.8:8443']);

  const owner = { username: 'owner', password: 'synthetic-password' };
  assert.equal((await nearby('auth/setup', owner)).status, 200);
  await host.watch();
  assert.equal((await lan('auth/login', owner)).status, 200);
  assert.equal(fixture.ran.some(({ name }) => name === 'wifi-connect' || name === 'hotspot-start'), false);
});
