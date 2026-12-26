'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { waitFor } = require('./helpers/util');

function withRadio(list, connect) {
  const fixture = createKiosk({
    device: { wifi: true, setup: 'auto' },
    commands: {
      'wifi-devices': () => ({ ok: true, out: 'wifi:disconnected::wlan0\n' }),
      'wifi-list': list,
      'wifi-connect': connect,
    },
  });
  return { kiosk: fixture.boot(), count: name => fixture.ran.filter(entry => entry.name === name).length };
}

test('the settings page and setup clients share a slow Wi-Fi scan and do not make a join wait for extra scans', async () => {
  let finish;
  const scanning = new Promise(resolve => { finish = resolve; });
  const { kiosk, count } = withRadio(() => scanning, () => ({ ok: true }));
  await kiosk.watch();
  const readers = Array.from({ length: 8 }, () => kiosk.local('network'));
  await waitFor(() => count('wifi-list') > 0);
  const settings = kiosk.local('wifi/networks');
  const join = kiosk.local('wifi/connect', { ssid: 'Hall' });
  assert.equal(count('wifi-connect'), 0);
  finish({ ok: true, out: ':Hall:68:\n:Hall:72:\n:Staff:60:WPA2\n' });
  for (const { data } of await Promise.all(readers)) {
    assert.deepEqual(data.networks, [
      { ssid: 'Hall', signal: 72, secured: false },
      { ssid: 'Staff', signal: 60, secured: true },
    ]);
  }
  assert.equal((await settings).data.networks.length, 3);
  assert.equal((await join).status, 200);
  assert.equal(count('wifi-connect'), 1);
  assert.equal(count('wifi-list'), 1);
});

test('a failed scan can be retried and settings refresh the setup list', async () => {
  const { kiosk, count } = withRadio(() => count('wifi-list') === 1
    ? { ok: false, error: 'Scan timed out.' } : { ok: true, out: ':Hall:75:WPA2\n' });
  await kiosk.watch();
  const [first, second] = await Promise.all([kiosk.local('wifi/networks'), kiosk.local('wifi/networks')]);
  assert.deepEqual([first.status, second.status], [502, 502]);
  assert.equal((await kiosk.local('wifi/networks')).status, 200);
  assert.equal((await kiosk.local('network')).data.networks[0].ssid, 'Hall');
  assert.equal(count('wifi-list'), 2);
});

test('a scan requested during a join waits until NetworkManager is free', async () => {
  let finish;
  const connecting = new Promise(resolve => { finish = resolve; });
  const { kiosk, count } = withRadio(() => ({ ok: true, out: ':Hall:85:\n' }), () => connecting);
  await kiosk.watch();
  const join = kiosk.local('wifi/connect', { ssid: 'Hall' });
  await waitFor(() => count('wifi-connect') > 0);
  const scan = kiosk.local('wifi/networks');
  assert.equal(count('wifi-list'), 1, 'only the scan for the unfamiliar network has run');
  finish({ ok: true });
  assert.equal((await join).status, 200);
  assert.equal((await scan).status, 200);
  assert.equal(count('wifi-list'), 2);
});

test('an intermittent adapter status timeout leaves the phone on the setup hotspot', async () => {
  const radio = { addresses: [], uptime: 0 };
  let status = { ok: true, out: 'wifi:disconnected::wlan0\n' };
  const fixture = createKiosk({
    radio, device: { wifi: true, setup: 'hotspot' },
    config: { admin: { username: 'owner', passwordHash: 'synthetic' } },
    commands: { 'wifi-devices': () => status },
  });
  const kiosk = fixture.boot();
  const poll = async next => {
    status = next;
    radio.uptime += 5000;
    await kiosk.watch();
  };
  const working = status;
  const timeout = { ok: false, out: '', error: 'This took too long.' };
  radio.uptime = 30000;
  await kiosk.watch();
  const first = kiosk.display().network.hotspot;
  assert.ok(first);
  for (const result of [timeout, working, timeout]) {
    await poll(result);
    assert.deepEqual(kiosk.display().network.hotspot, first);
  }
  assert.equal(fixture.ran.filter(item => item.name === 'hotspot-start').length, 1);
  await poll(timeout);
  assert.equal(kiosk.display().network.hotspot, null);
  await poll(working);
  assert.ok(kiosk.display().network.hotspot);
  await poll({ ok: true, out: '' });
  assert.equal(kiosk.display().network.hotspot, null);
});
