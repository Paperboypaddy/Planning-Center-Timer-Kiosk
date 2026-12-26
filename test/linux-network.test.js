'use strict';

// How a phone gives a Linux kiosk its network, on the bundled host with
// stand-ins for the radios. The rules are in docs/NETWORK-SETUP.md.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { waitFor } = require('./helpers/util');

const SECOND = 1000, MINUTE = 60 * SECOND;
const owner = { username: 'owner', password: 'synthetic-password' };
const HALL = { device: 'wlan0', address: '192.0.2.4', prefix: 24 };
const CABLE = { device: 'eth0', address: '198.51.100.7', prefix: 24 };

// A dedicated kiosk with Wi-Fi. `world` is what a test changes: whether
// Bluetooth works, which saved networks are in reach and which password is right.
function start({ setup = 'auto', headless = false, addresses = [], bluetooth = false, saved = [], config } = {}) {
  const radio = { uptime: 0, addresses, bluetooth };
  const world = { reach: false, password: 'venue-secret', stations: '', managed: true,
    saved: saved.map((ssid, i) => ({ id: `known-${i}`, name: ssid, ssid, password: 'venue-secret' })) };
  const escaped = text => text.replace(/[\\:]/g, '\\$&');
  const join = () => { radio.addresses = [...radio.addresses.filter(({ device }) => device !== HALL.device), HALL]; };
  const fixture = createKiosk({ radio, config, device: { wifi: true, setup, headless }, commands: {
    'wifi-devices': () => ({ ok: true, out: `wifi:${world.managed ? 'disconnected' : 'unmanaged'}::wlan0\nethernet:unavailable::eth0\n` }),
    'wifi-list': () => ({ ok: true, out: ' :Hall:60:WPA2\n :Hall:80:WPA2\n :Guests:40:\n' }),
    'wifi-current': () => ({ ok: true, out: '*:Hall\n' }),
    'wifi-saved': () => ({ ok: true, out: ['0:802-3-ethernet:Wired', ...world.saved.map(({ id, name }) => `${id}:802-11-wireless:${escaped(name)}`)].join('\n') }),
    'wifi-ssid': ({ id }) => ({ ok: true, out: escaped(world.saved.find(other => other.id === id).ssid) + '\n' }),
    'wifi-forget': ({ id }) => { world.saved = world.saved.filter(other => other.id !== id); return { ok: true }; },
    'wifi-resume': () => { if (world.reach && world.saved.some(({ password }) => password === world.password)) join(); return { ok: true }; },
    'hotspot-phones': () => ({ ok: true, out: world.stations }),
    'wifi-connect': ({ ssid, password, profile }) => {
      // As nmcli does it: the password goes into a profile that it already has.
      const known = world.saved.find(other => profile ? other.name === profile : other.ssid === ssid);
      if (known) known.password = password;
      else world.saved.push({ id: `new-${fixture.ran.length}`, name: profile || ssid, ssid, password });
      if (password !== world.password) return { ok: false, error: `No answer with ${password}` };
      join();
      return { ok: true };
    },
  } });
  const kiosk = fixture.boot();
  const pass = async (ms, step = 5 * SECOND) => {
    for (const end = radio.uptime + ms; radio.uptime < end;) { radio.uptime += step; await kiosk.watch(); }
  };
  const code = () => new URL(kiosk.display().locator || 'servicetimer://pair').searchParams;
  return { fixture, kiosk, radio, world, pass, code, count: name => fixture.ran.filter(entry => entry.name === name).length };
}
const claimed = { admin: { username: 'owner', role: 'admin', passwordHash: 'x' }, services: [] };
const token = value => ({ headers: { 'x-network-token': value } });

test('a kiosk that loses its network shows a Bluetooth code, and stops when the network is back', async () => {
  const { kiosk, radio, pass, code } = start({ addresses: [HALL], bluetooth: true, config: claimed });
  await pass(MINUTE);
  assert.equal(radio.running, undefined, 'an online kiosk with an administrator offers nothing');
  assert.equal(code().has('networkToken'), false);
  radio.addresses = [];
  await pass(50 * SECOND);
  assert.match(kiosk.display().view.message, /Looking/);
  assert.equal(radio.running, undefined);
  await pass(20 * SECOND);
  const { view, network } = kiosk.display();
  assert.deepEqual([view.title, view.qr, network.offline, network.hotspot], ['No network', 'large', true, null]);
  assert.deepEqual([code().get('bluetooth'), code().has('address'), code().has('setupToken'), code().get('networkToken').length], ['1', false, false, 43]);
  assert.equal((await kiosk.phone()('auth/status')).data.networkSetup, true);

  radio.addresses = [HALL];
  await pass(5 * SECOND);
  assert.equal(radio.running, false);
  assert.equal(code().has('networkToken'), false);
  assert.equal((await kiosk.phone()('auth/status')).data.networkSetup, undefined);
});

test('a new kiosk offers setup after 30 seconds, and with Bluetooth also while it is online', async () => {
  const offline = start({ bluetooth: true });
  await offline.pass(25 * SECOND);
  assert.equal(offline.radio.running, undefined);
  await offline.pass(10 * SECOND);
  assert.equal(offline.radio.running, true);
  assert.deepEqual([offline.code().has('setupToken'), offline.kiosk.display().view.title], [true, 'Set up Service Timer']);

  const online = start({ bluetooth: true, addresses: [CABLE] });
  await online.kiosk.watch();
  assert.deepEqual([online.code().get('bluetooth'), online.code().get('address')], ['1', 'https://198.51.100.7:8443']);
  await online.kiosk.local('auth/setup', owner);
  // The phone that did this may still need the connection.
  online.radio.phone = true;
  await online.pass(5 * SECOND);
  assert.equal(online.radio.running, true);
  assert.equal(online.code().has('networkToken'), false);
  online.radio.phone = false;
  await online.pass(5 * SECOND);
  assert.equal(online.radio.running, false);

  const plain = start({ addresses: [CABLE] });
  await plain.pass(2 * MINUTE);
  assert.equal(plain.count('hotspot-start'), 0, 'a hotspot is only for a kiosk without a network');
});

test('the hotspot opens without Bluetooth and gives way to a slow router', async () => {
  const { fixture, kiosk, radio, world, pass, code, count } = start({ config: claimed, saved: ['Hall'] });
  await pass(35 * SECOND);
  const first = kiosk.display().network.hotspot;
  assert.match(first.qr, /^WIFI:T:WPA;S:ServiceTimer-[0-9a-f]{8};P:[0-9a-f]{24};;$/);
  assert.deepEqual([code().has('bluetooth'), code().get('address')], [false, 'https://10.42.0.1:8443']);
  const order = fixture.ran.map(({ name }) => name);
  assert.ok(order.indexOf('wifi-list') < order.indexOf('hotspot-add'), 'it looks for networks first');

  await pass(5 * MINUTE);
  assert.equal(count('wifi-resume'), 1);
  assert.deepEqual(kiosk.display().network.hotspot, first, 'the same hotspot comes back');
  // A phone keeps it open, but not for ever.
  world.stations = 'Station 02:00:00:00:00:01 (on wlan0)\n';
  world.reach = true;
  await pass(9 * MINUTE);
  assert.equal(count('wifi-resume'), 1);
  await pass(8 * MINUTE);
  assert.equal(count('wifi-resume'), 2);
  assert.equal(kiosk.display().network.offline, false);
  assert.ok(!radio.addresses.some(({ address }) => address === '10.42.0.1'));
});

test('a dropped hotspot recovers without a saved network, but a brief address change leaves it alone', async () => {
  const { radio, pass, count, kiosk, code } = start({ config: claimed });
  await pass(35 * SECOND);
  const first = kiosk.display().network.hotspot;
  const original = radio.addresses;
  radio.addresses = [];
  await pass(20 * SECOND);
  radio.addresses = original;
  await pass(MINUTE);
  assert.equal(count('hotspot-start'), 1);

  // NetworkManager can drop the shared connection after it successfully
  // started. With no known networks there will be no periodic reconnect.
  radio.addresses = [];
  await pass(25 * SECOND);
  assert.equal(count('hotspot-start'), 1);
  await pass(10 * SECOND);
  assert.equal(count('hotspot-start'), 2);
  assert.equal(count('wifi-resume'), 0);
  assert.equal(code().get('address'), 'https://10.42.0.1:8443');
  assert.deepEqual(kiosk.display().network.hotspot, first);
});

test('after losing a hotspot the kiosk prefers Bluetooth if it has become available', async () => {
  const { radio, pass, count, kiosk, code } = start({ config: claimed });
  await pass(35 * SECOND);
  radio.addresses = [];
  radio.bluetooth = true;
  await pass(40 * SECOND);
  assert.equal(code().get('bluetooth'), '1');
  assert.equal(kiosk.display().network.hotspot, null);
  assert.equal(count('hotspot-start'), 1);
  radio.addresses = [CABLE];
  await pass(5 * SECOND);
  assert.equal(radio.running, false);
  assert.equal(kiosk.display().network.offline, false);
});

test('Wi-Fi settings follow a removed and restored adapter while Ethernet stays up', async () => {
  const { world, pass, count, kiosk } = start({ config: claimed, addresses: [CABLE] });
  const available = async () => (await kiosk.local('state')).data.wifi.supported;
  const networks = async () => (await kiosk.local('network')).data.networks.map(network => network.ssid);
  await kiosk.watch();
  assert.equal(await available(), true);
  assert.deepEqual(await networks(), ['Hall', 'Guests']);
  world.managed = false;
  await pass(MINUTE);
  assert.equal(await available(), false);
  assert.deepEqual(await networks(), []);
  world.managed = true;
  await pass(MINUTE);
  assert.equal(await available(), true);
  assert.deepEqual(await networks(), ['Hall', 'Guests']);
  assert.equal(count('wifi-devices'), 3);
  assert.equal(count('hotspot-start'), 0);
  assert.equal(kiosk.display().network.offline, false);
});

test('Bluetooth that stops working leads to the hotspot, and the settings choose', async () => {
  const both = start({ bluetooth: true });
  await both.pass(35 * SECOND);
  both.radio.running = both.radio.bluetooth = false;
  await both.pass(5 * SECOND);
  assert.ok(both.kiosk.display().network.hotspot);

  const only = start({ setup: 'bluetooth' });
  await only.pass(2 * MINUTE);
  assert.equal(only.count('hotspot-start'), 0);
  const hotspot = start({ setup: 'hotspot', bluetooth: true });
  await hotspot.pass(35 * SECOND);
  assert.deepEqual([hotspot.count('bluetooth-start'), hotspot.count('hotspot-start')], [0, 1]);
  const off = start({ setup: 'off', bluetooth: true });
  await off.pass(5 * MINUTE);
  assert.deepEqual([off.count('bluetooth-start'), off.count('hotspot-start')], [0, 0]);
  assert.match(off.kiosk.display().view.message, /Ethernet cable/);
  // Something else runs this Wi-Fi, so it is left alone.
  const other = start({ config: claimed });
  other.world.managed = false;
  await other.pass(5 * MINUTE);
  assert.equal(other.count('hotspot-add'), 0);
  assert.match(other.kiosk.display().view.message, /Ethernet cable/);
  // A desktop has its own settings.
  const desktop = start({ setup: null, bluetooth: true });
  await desktop.pass(5 * MINUTE);
  assert.deepEqual(desktop.fixture.ran, []);
});

test('a phone joins a network over Bluetooth and reads the result there', async () => {
  const { fixture, kiosk, pass, world, code } = start({ bluetooth: true, config: claimed, saved: ['Old'] });
  await pass(35 * SECOND);
  const phone = kiosk.phone('bluetooth', 'bluetooth');
  const allowed = token(code().get('networkToken'));
  const before = await phone('network', undefined, allowed);
  assert.deepEqual(before.data, { online: false, mode: 'bluetooth', ssid: null, error: null, addresses: [],
    networks: [{ ssid: 'Hall', signal: 80, secured: true }, { ssid: 'Guests', signal: 40, secured: false }] });

  const failed = await phone('network/join', { ssid: 'Hall', password: 'wrong-secret' }, allowed);
  assert.deepEqual([failed.status, failed.data.error, failed.data.online], [502, 'No answer with ***', false]);
  assert.deepEqual(world.saved.map(({ ssid }) => ssid), ['Old'], 'a network that does not work is forgotten');
  assert.match(kiosk.display().view.detail, /did not work/);
  assert.equal((await phone('network/join', { ssid: 'x'.repeat(33) }, allowed)).status, 400);

  const [joined, second] = await Promise.all([phone('network/join', { ssid: 'Hall', password: 'venue-secret' }, allowed),
    phone('network/join', { ssid: 'Guests' }, allowed)]);
  assert.deepEqual([joined.status, second.status], [200, 409]);
  assert.deepEqual([joined.data.online, joined.data.ssid, joined.data.error, joined.data.addresses], [true, 'Hall', null, ['https://192.0.2.4:8443']]);
  assert.doesNotMatch(JSON.stringify([...fixture.storage]), /venue-secret|wrong-secret/);
});

test('a wrong password leaves a known network as it was, and a new one replaces it', async () => {
  const hall = 'Hall: \\5 GHz', names = [hall, 'Hall', hall + ' 2'];
  for (const bluetooth of [true, false]) {
    const { kiosk, radio, world, pass, code } = start({ bluetooth, config: claimed, saved: names });
    const phone = kiosk.phone(bluetooth ? 'bluetooth' : '10.42.0.20', bluetooth ? 'bluetooth' : undefined);
    const join = async password => {
      const { status } = await phone('network/join', { ssid: hall, password }, token(code().get('networkToken')));
      await waitFor(() => !kiosk.display().network.joining);
      return status;
    };
    await pass(35 * SECOND);
    const before = structuredClone(world.saved);
    assert.equal(await join('wrong-secret'), bluetooth ? 502 : 202);
    assert.deepEqual(world.saved, before);
    world.reach = true;
    await pass(20 * MINUTE);
    assert.equal(kiosk.display().network.offline, false, 'it comes back by itself');

    world.password = 'new-secret';
    radio.addresses = [];
    await pass(70 * SECOND);
    assert.equal(await join('new-secret'), bluetooth ? 200 : 202);
    assert.deepEqual(world.saved.map(({ ssid, password }) => [ssid, password]),
      [['Hall', 'venue-secret'], [hall + ' 2', 'venue-secret'], [hall, 'new-secret']]);
  }
});

test('a phone on the hotspot gets its answer before the hotspot closes', async () => {
  const { kiosk, radio, pass, code, count } = start({ config: claimed });
  await pass(35 * SECOND);
  const phone = kiosk.phone('10.42.0.20');
  const allowed = token(code().get('networkToken'));
  const wrong = await phone('network/join', { ssid: 'Hall', password: 'wrong-secret' }, allowed);
  assert.deepEqual([wrong.status, wrong.data], [202, { accepted: true }]);
  assert.equal(kiosk.display().view.title, 'Connecting');
  assert.equal((await phone('network/join', { ssid: 'Hall' }, allowed)).status, 409);
  await waitFor(() => count('hotspot-start') === 2 && !kiosk.display().network.joining);
  assert.equal((await phone('network', undefined, allowed)).data.error, 'No answer with ***');

  assert.equal((await phone('network/join', { ssid: 'Hall', password: 'venue-secret' }, allowed)).status, 202);
  await waitFor(() => radio.addresses.includes(HALL) && !kiosk.display().network.joining);
  await pass(5 * SECOND);
  // The phone is on the church's network again and asks there.
  const result = await kiosk.phone('192.0.2.30')('network', undefined, allowed);
  assert.deepEqual([result.status, result.data.online, result.data.mode, result.data.addresses], [200, true, null, ['https://192.0.2.4:8443']]);
});

test('the network code expires and opens nothing else', async () => {
  const { fixture, kiosk, radio, pass, code } = start({ bluetooth: true, config: claimed });
  await pass(35 * SECOND);
  const phone = kiosk.phone('bluetooth', 'bluetooth');
  const first = code().get('networkToken');
  await pass(2 * MINUTE);
  assert.equal(code().get('networkToken'), first);
  await pass(MINUTE + 5 * SECOND);
  const second = code().get('networkToken');
  assert.notEqual(second, first);
  assert.equal((await phone('network', undefined, token(first))).status, 200, 'the last code still works');
  for (const route of ['state', 'timer', 'operators', 'displays', 'wifi/status', 'pco/status']) {
    assert.equal((await phone(route, undefined, token(second))).status, 401, route);
  }
  for (const route of ['wifi/connect', 'timer', 'settings', 'pco/oauth/start', 'operators']) {
    assert.equal((await phone(route, {}, token(second))).status, 401, route);
  }
  for (const bad of [undefined, '', 'x'.repeat(43), first.toLowerCase()]) assert.equal((await phone('network', undefined, token(bad))).status, 401);
  assert.equal((await phone('network/join', { ssid: 'Hall' })).status, 401);

  await pass(7 * MINUTE);
  assert.equal((await phone('network', undefined, token(first))).status, 401, 'ten minutes');
  const late = code().get('networkToken');
  radio.addresses = [HALL];
  await pass(5 * SECOND);
  assert.equal((await phone('network', undefined, token(late))).status, 200, 'the result, just after');
  assert.equal((await phone('network/join', { ssid: 'Hall' }, token(late))).status, 401);
  await pass(5 * MINUTE);
  assert.equal((await phone('network', undefined, token(late))).status, 401);
  assert.doesNotMatch(JSON.stringify([fixture.ran, ...fixture.storage]), new RegExp([first, second, late].join('|')));
});

test('an administrator may use the same routes, and others may not', async () => {
  const { kiosk } = start({ addresses: [HALL] });
  await kiosk.watch();
  await kiosk.local('auth/setup', owner);
  const admin = kiosk.phone(), viewer = kiosk.phone();
  assert.equal((await admin('auth/login', owner)).status, 200);
  assert.equal((await admin('operators', { username: 'viewer', password: 'synthetic-viewer', role: 'viewer' })).status, 200);
  await viewer('auth/login', { username: 'viewer', password: 'synthetic-viewer' });
  assert.deepEqual([(await admin('network')).data.ssid, (await viewer('network')).status], ['Hall', 403]);
  assert.equal((await admin('network/join', { ssid: 'Hall', password: 'venue-secret' })).status, 200);
});

test('a TV that follows the kiosk never gets the network code', async () => {
  const { kiosk, radio, pass, code } = start({ bluetooth: true, addresses: [HALL] });
  await kiosk.watch();
  await kiosk.local('auth/setup', owner);
  const { data: { code: pin } } = await kiosk.local('displays/enroll', { name: 'Lobby' });
  const { data: tv } = await kiosk.phone()('tv-display/enroll', { code: pin });
  radio.addresses = [];
  await pass(70 * SECOND);
  const secret = code().get('networkToken');
  assert.equal(secret.length, 43);
  const shown = await kiosk.phone()('tv-display/snapshot', undefined, { headers: { authorization: `Bearer ${tv.token}` } });
  assert.equal(shown.status, 200);
  assert.ok(!JSON.stringify(shown).includes(secret));
  assert.ok(!('network' in shown.data) && !('locator' in shown.data));
});

test('a phone beside a new kiosk without a screen needs no code, for 15 minutes', async () => {
  const { kiosk, radio, pass } = start({ headless: true });
  await pass(35 * SECOND);
  const beside = kiosk.phone('10.42.0.20'), building = kiosk.phone('192.0.2.30');
  const status = await beside('auth/status');
  assert.deepEqual([status.data.nearbySetup, status.data.networkSetup, status.data.setupTokenRequired], [true, true, undefined]);
  assert.equal((await building('auth/status')).data.nearbySetup, undefined);
  assert.equal((await building('auth/status')).data.setupTokenRequired, true);
  assert.equal((await building('network')).status, 401);
  assert.equal((await building('auth/setup', owner)).status, 403);
  assert.equal((await beside('network')).data.networks.length, 2);
  // With a cable, a request may come from the building's network.
  radio.addresses.push(CABLE);
  assert.equal((await beside('network')).status, 401);
  assert.equal((await beside('auth/setup', owner)).status, 403);
  radio.addresses.pop();

  assert.equal((await beside('auth/setup', owner)).status, 200);
  const stranger = kiosk.phone('10.42.0.21');
  assert.equal((await stranger('auth/status')).data.nearbySetup, undefined, 'once claimed, it needs the account');
  assert.equal((await stranger('network')).status, 401);
  assert.equal((await stranger('auth/setup', { ...owner, username: 'other' })).status, 409);
  assert.equal((await beside('network')).status, 200, 'the new administrator goes on');
  assert.equal((await beside('network/join', { ssid: 'Hall', password: 'venue-secret' })).status, 202);

  const late = start({ headless: true, bluetooth: true });
  await late.pass(14 * MINUTE);
  const phone = late.kiosk.phone('bluetooth', 'bluetooth');
  assert.equal((await phone('auth/status')).data.nearbySetup, true);
  await late.pass(MINUTE);
  assert.equal((await phone('auth/status')).data.nearbySetup, undefined);
  assert.equal((await phone('network/join', { ssid: 'Hall' })).status, 401);
  assert.equal((await phone('auth/setup', owner)).status, 403);
});

test('a hotspot without a screen is open and has the name that the phone looks for', async () => {
  const { fixture, kiosk, pass } = start({ headless: true });
  await pass(35 * SECOND);
  const { ssid, password } = fixture.ran.find(({ name }) => name === 'hotspot-add');
  assert.match(ssid, /^Service Timer [0-9A-F]{4}$/);
  assert.equal(ssid.slice(-4), Buffer.from(fixture.fingerprint, 'base64').toString('hex').slice(0, 4).toUpperCase());
  assert.equal(password, '');
  assert.equal((await kiosk.phone()('auth/status')).data.networkSetup, true);
});

test('a kiosk with a screen always asks for its code', async () => {
  const { kiosk, pass, code } = start({ bluetooth: true });
  await pass(35 * SECOND);
  const phone = kiosk.phone('bluetooth', 'bluetooth');
  const status = await phone('auth/status', undefined, { headers: { via: 'bluetooth', 'x-via': 'bluetooth' } });
  assert.deepEqual([status.data.nearbySetup, status.data.setupTokenRequired], [undefined, true]);
  assert.equal((await phone('network')).status, 401);
  assert.equal((await phone('auth/setup', owner)).status, 403);
  assert.equal((await phone('auth/setup', { ...owner, setupToken: code().get('setupToken') })).status, 200);
});
