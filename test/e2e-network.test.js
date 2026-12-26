'use strict';

// A dedicated kiosk. Its NetworkManager and radios outlive the host process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');
const { waitFor } = require('./helpers/util');

const owner = { username: 'fixture', password: 'synthetic-password' };
const wifi = { ssid: 'Hall', password: 'synthetic-wifi' };
const hotspot = { device: 'wlan0', address: '10.42.0.1', prefix: 24 };
const hall = { ...hotspot, address: '192.0.2.15' };
const scan = kiosk => new URL(kiosk.display().locator).searchParams;
const token = qr => ({ headers: { 'x-network-token': qr.get('networkToken') } });

function dedicated(pcoBase) {
  const started = Date.now();
  const radio = { uptime: 0, addresses: [], profile: '', busy: false };
  function connect(profile, address) {
    radio.profile = profile;
    radio.addresses = radio.addresses.filter(card => card.device !== 'wlan0');
    if (address) radio.addresses.push(address);
  }
  const fixture = createKiosk({
    now: () => started + radio.uptime, pcoBase, device: { wifi: true, setup: 'auto' }, radio,
    commands: {
      'wifi-devices': () => ({ ok: true, out: `wifi:${radio.profile ? 'connected' : 'disconnected'}:${radio.profile}:wlan0\n` }),
      'wifi-list': () => ({ ok: true, out: ' :Hall:88:WPA2\n' }),
      'wifi-current': () => ({ ok: true, out: '*:Hall\n' }),
      'hotspot-start': () => { connect('ServiceTimer-FirstRun', hotspot); return { ok: true }; },
      'hotspot-stop': () => {
        if (radio.busy || radio.profile !== 'ServiceTimer-FirstRun') return { ok: false };
        connect('');
        return { ok: true };
      },
      'wifi-connect': ({ ssid, password }) => {
        if (radio.busy || ssid !== wifi.ssid || password !== wifi.password) return { ok: false, error: 'Could not join.' };
        connect(ssid, hall);
        return { ok: true };
      },
    },
  });
  return { fixture, radio, connect, async pass(kiosk, ms) { radio.uptime += ms; await kiosk.watch(); } };
}

test('after restart a lingering setup hotspot is retired before the phone scans the new codes', async () => {
  const { fixture, radio, pass } = dedicated();
  let kiosk = fixture.boot();
  await pass(kiosk, 30000);
  const first = kiosk.display().network.hotspot.qr;

  radio.busy = true;
  kiosk = fixture.boot();
  const result = await kiosk.local('network'); // Settings may open before the first background check.
  assert.deepEqual([result.data.online, result.data.addresses], [false, []]);
  assert.equal(kiosk.display().network.offline, true, 'the old hotspot is not the building network');
  assert.equal(kiosk.display().locator, null);
  radio.busy = false;
  await pass(kiosk, 5000);
  assert.deepEqual(radio.addresses, []);
  await pass(kiosk, 25000);
  assert.notEqual(kiosk.display().network.hotspot.qr, first);
  const qr = scan(kiosk);
  assert.equal(qr.get('id'), fixture.fingerprint);
  const phone = kiosk.phone('10.42.0.12');
  assert.equal((await phone('network', undefined, token(qr))).data.mode, 'hotspot');
  assert.equal((await phone('network/join', wifi, token(qr))).status, 202);
  await waitFor(() => !kiosk.display().network.joining);
  const lan = kiosk.phone('192.0.2.30');
  assert.deepEqual((await lan('network', undefined, token(qr))).data.addresses, ['https://192.0.2.15:8443']);
  assert.equal((await lan('auth/setup', { ...owner, setupToken: qr.get('setupToken') })).status, 200);
  await kiosk.watch();
  assert.equal(kiosk.display().view.screen, 'signin');
});

test('a regular Wi-Fi network can use the same address as the setup hotspot', async () => {
  const { fixture, connect, pass } = dedicated();
  connect('Hall', hotspot);
  const kiosk = fixture.boot();
  await kiosk.watch();
  await pass(kiosk, 30000);
  assert.equal(kiosk.display().network.offline, false);
  assert.equal(scan(kiosk).get('address'), 'https://10.42.0.1:8443');
  assert.equal(scan(kiosk).has('networkToken'), false);
  assert.equal(fixture.ran.filter(c => c.name === 'hotspot-stop').length, 1);
});

test('a phone can retry on the same hotspot even if Bluetooth becomes available', async () => {
  const { fixture, radio, pass } = dedicated();
  const kiosk = fixture.boot();
  await pass(kiosk, 30000);
  const initial = kiosk.display().network.hotspot;
  const qr = scan(kiosk);
  const phone = kiosk.phone('10.42.0.12');
  assert.equal((await phone('network', undefined, token(qr))).data.mode, 'hotspot');
  radio.bluetooth = true;
  const typo = { ...wifi, password: 'wrong-password' };
  assert.equal((await phone('network/join', typo, token(qr))).status, 202);
  await waitFor(() => !kiosk.display().network.joining);
  assert.deepEqual(kiosk.display().network.hotspot, initial);
  const { data } = await phone('network', undefined, token(qr));
  assert.deepEqual([data.mode, data.online, data.error], ['hotspot', false, 'Could not join.']);
  assert.equal((await phone('network/join', wifi, token(qr))).status, 202);
  await waitFor(() => !kiosk.display().network.joining);
  const lan = kiosk.phone('192.0.2.30');
  assert.equal((await lan('network', undefined, token(qr))).data.online, true);
  assert.equal((await lan('auth/setup', { ...owner, setupToken: qr.get('setupToken') })).status, 200);
});

test('a failed hotspot handover can be retried, then Bluetooth restores a running service', async t => {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access', items: [{ title: 'Opening', length: 300 }] });
  t.after(() => mock.close());
  const { fixture, radio, connect, pass } = dedicated(`http://127.0.0.1:${mock.port}/services/v2`);
  const kiosk = fixture.boot();
  await pass(kiosk, 30000);
  const qr = scan(kiosk);
  const phone = kiosk.phone('10.42.0.12');
  const submit = async () => {
    assert.equal((await phone('network/join', wifi, token(qr))).status, 202);
    await waitFor(() => !kiosk.display().network.joining);
  };
  radio.busy = true;
  await submit();
  const { data: failed } = await phone('network', undefined, token(qr));
  assert.deepEqual([failed.online, failed.mode], [false, 'hotspot']);
  assert.ok(failed.error);
  assert.equal(fixture.ran.some(c => c.name === 'wifi-connect'), false);
  radio.busy = false;
  await submit();

  const lan = kiosk.phone('192.0.2.30');
  assert.equal((await lan('network', undefined, token(qr))).data.online, true);
  assert.equal((await lan('auth/setup', { ...owner, setupToken: qr.get('setupToken') })).status, 200);
  await kiosk.watch();
  const state = new URL((await lan('pco/oauth/start', {})).data.url).searchParams.get('state');
  assert.equal((await lan('pco/oauth/finish', { state, code: 'sample' })).data.connected, true);
  const { id } = (await lan('pco/import', { planIds: ['90197325'] })).data.created[0];
  const { revision } = (await lan('timer')).data;
  const loaded = (await lan('timer', { action: 'load', id, revision })).data;
  const running = (await lan('timer', { action: 'start', revision: loaded.revision, indexAtClick: 0 })).data;
  assert.ok(running.deadline);

  connect('');
  radio.bluetooth = true;
  await kiosk.watch();
  await pass(kiosk, 60000);
  const during = kiosk.display();
  assert.deepEqual([during.view.title, during.view.detail, during.view.qr], ['Opening', 'No network', 'small']);
  const recovery = scan(kiosk);
  assert.equal(recovery.get('bluetooth'), '1');
  const bluetooth = kiosk.phone('bluetooth', 'bluetooth');
  const joined = await bluetooth('network/join', wifi, token(recovery));
  assert.deepEqual(joined.data.addresses, ['https://192.0.2.15:8443']);
  await kiosk.watch();
  assert.deepEqual([kiosk.display().deadline, kiosk.display().view.qr], [running.deadline, null]);
  const restored = (await lan('timer')).data;
  assert.deepEqual([restored.revision, restored.deadline], [running.revision, running.deadline]);
});

test('a returning Ethernet cable ends setup even when the hotspot is slow to close', async () => {
  const { fixture, radio, pass } = dedicated();
  const kiosk = fixture.boot();
  assert.equal((await kiosk.local('auth/setup', owner)).status, 200);
  await pass(kiosk, 30000);
  assert.ok(kiosk.display().network.hotspot);
  radio.busy = true;
  radio.addresses.push({ device: 'eth0', prefix: 24, address: '198.51.100.4' });
  await kiosk.watch();
  assert.equal((await kiosk.local('auth/status')).data.networkSetup, undefined);
  assert.deepEqual((await kiosk.local('network')).data.addresses, ['https://198.51.100.4:8443']);
  radio.busy = false;
  await pass(kiosk, 5000);
  assert.equal(kiosk.display().network.hotspot, null);
  assert.equal(scan(kiosk).get('address'), 'https://198.51.100.4:8443');
});
