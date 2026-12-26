'use strict';

// TV power, Wi-Fi, restarts and updates on the bundled Linux host. The app's
// commands are recorded instead of started. linux-network.test.js has the rest
// of the network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMockPco } = require('./helpers/mock-pco');
const { createKiosk } = require('./helpers/kiosk');
const { compareVersions, getUpdateInfo } = require('../tv-host/linux/update');
const { parseFields, sanitizeError, validNetwork } = require('../tv-host/linux/wifi');

const owner = { username: 'owner', password: 'synthetic-password' };

test('TV power goes through fixed commands', async () => {
  const fixture = createKiosk({ device: { cec: true }, commands: { tv: ({ command }) => ({ ok: true, out: command === 'status' ? 'opening\npower status: standby\n' : '' }) } });
  const kiosk = fixture.boot();
  assert.deepEqual((await kiosk.local('state')).data.tv, { available: true, autoOn: false, leadMinutes: 30 });
  assert.equal((await kiosk.local('tv/status')).data.power, 'standby');
  assert.equal((await kiosk.local('tv/on', {})).status, 200);
  assert.equal((await kiosk.local('tv/off', {})).status, 200);
  assert.deepEqual(fixture.ran, [{ name: 'tv', command: 'status' }, { name: 'tv', command: 'on' }, { name: 'tv', command: 'off' }]);

  const without = createKiosk();
  const plain = without.boot();
  assert.equal((await plain.local('tv/status')).data.available, false);
  assert.equal((await plain.local('tv/on', {})).status, 502);
  assert.deepEqual(without.ran, []);
});

test('settings are checked, saved and need an administrator', async () => {
  const fixture = createKiosk({ device: { canReboot: true } });
  const kiosk = fixture.boot();
  const saved = await kiosk.local('settings', { tvAutoOn: true, tvLeadMinutes: 45, rebootCron: '30 4 * * *', updatePrereleases: true });
  assert.deepEqual(saved.data, { tvAutoOn: true, tvLeadMinutes: 45, rebootCron: '30 4 * * *', updatePrereleases: true });
  assert.deepEqual(fixture.config().tv, { autoOn: true, leadMinutes: 45 });
  const { reboot, updatePrereleases } = (await kiosk.local('state')).data;
  assert.deepEqual(reboot, { supported: true, cron: '30 4 * * *' });
  assert.equal(updatePrereleases, true);
  assert.equal((await kiosk.local('settings', { rebootCron: '06:15' })).data.rebootCron, '15 6 * * *');
  for (const bad of [{ rebootCron: 'not a cron' }, { rebootCron: '' }, { tvLeadMinutes: -5 }, { tvLeadMinutes: 'x' }, { tvLeadMinutes: 601 }]) {
    assert.equal((await kiosk.local('settings', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await kiosk.local('settings', { rebootCron: null })).data.rebootCron, null);
  assert.equal(fixture.config().tv.leadMinutes, 45);
  assert.equal((await kiosk.phone()('settings', { tvAutoOn: false })).status, 401);
});

test('Wi-Fi lists networks and joins one without keeping its password', async () => {
  const commands = {
    'wifi-devices': () => ({ ok: true, out: 'wifi:connected:ChurchWiFi:wlan0\n' }),
    'wifi-list': () => ({ ok: true, out: '*:ChurchWiFi:92:WPA2\n::40:\n:My\\:Network:75:\n' }),
    'wifi-current': () => ({ ok: true, out: ':Other\n*:ChurchWiFi\n' }),
    'wifi-connect': ({ password }) => password === 'hunter2' ? { ok: true } : { ok: false, error: `bad secret ${password}` },
  };
  const fixture = createKiosk({ device: { wifi: true, setup: 'auto' }, commands });
  const kiosk = fixture.boot();
  await kiosk.watch();
  assert.deepEqual((await kiosk.local('state')).data.wifi, { supported: true });
  assert.deepEqual((await kiosk.local('wifi/networks')).data.networks, [
    { inUse: true, ssid: 'ChurchWiFi', signal: 92, security: 'WPA2' }, { inUse: false, ssid: 'My:Network', signal: 75, security: '--' }]);
  assert.deepEqual((await kiosk.local('wifi/status')).data, { supported: true, connectedSsid: 'ChurchWiFi' });
  assert.equal((await kiosk.local('wifi/connect', { ssid: 'ChurchWiFi', password: 'hunter2' })).status, 200);
  const refused = await kiosk.local('wifi/connect', { ssid: 'Church: Guest "5GHz"\\Net', password: 'p a s s \u2014 x:y' });
  assert.deepEqual([refused.status, refused.data.error], [502, 'bad secret ***']);
  const { profile, ...command } = fixture.ran.findLast(({ name }) => name === 'wifi-connect');
  assert.match(profile, /^Church: Guest "5GHz"\\Net [0-9a-f]{8}$/);
  assert.deepEqual(command, { name: 'wifi-connect', ssid: 'Church: Guest "5GHz"\\Net', password: 'p a s s \u2014 x:y' });
  assert.doesNotMatch(JSON.stringify([...fixture.storage]), /hunter2/);

  const wired = createKiosk().boot();
  assert.equal((await wired.local('state')).data.wifi.supported, false);
  assert.equal((await wired.local('wifi/connect', { ssid: 'X', password: 'y' })).status, 502);
  assert.equal((await wired.local('wifi/networks')).status, 502);
});

test('network names and passwords have limits', () => {
  assert.ok(validNetwork('Hall', ''));
  assert.ok(validNetwork('é'.repeat(16), 'x'.repeat(128)));
  for (const [ssid, password] of [['', 'x'], ['  ', 'x'], ['é'.repeat(17), 'x'], ['x'.repeat(33), 'x'], ['a\nb', 'x'], ['a', 'x\0'], ['a', 'x'.repeat(129)], [5, 'x'], ['a', null]]) assert.ok(!validNetwork(ssid, password));
  assert.deepEqual(parseFields(':My\\:Net\\\\work:75:WPA2'), ['', 'My:Net\\work', '75', 'WPA2']);
  assert.deepEqual(parseFields(''), ['']);
  assert.equal(sanitizeError('hunter2 appears twice: hunter2', 'hunter2'), '*** appears twice: ***');
  assert.equal(sanitizeError('', 'hunter2'), '');
});

test('the TV turns on once before the next service', async t => {
  const mock = await startMockPco();
  t.after(() => mock.close());
  const service = Date.parse('2026-08-09T09:00:00-05:00');
  let clock = service - 11 * 60000;
  const config = { pco: { apiKey: 'synthetic' }, tv: { autoOn: true, leadMinutes: 10 }, services: [{ id: 'a', name: 'Sunday', serviceId: '90197325' }] };
  const boot = changes => {
    const fixture = createKiosk({ config: { ...config, ...changes }, device: { cec: true }, pcoBase: `http://127.0.0.1:${mock.port}/services/v2`, now: () => clock });
    return { fixture, kiosk: fixture.boot() };
  };
  const { fixture, kiosk } = boot();
  await kiosk.tick();
  assert.deepEqual(fixture.ran, []);
  assert.equal(fixture.config().services[0].serviceTypeId, '10', 'the service type is saved for next time');
  clock += 2 * 60000;
  await kiosk.tick(); await kiosk.tick();
  assert.deepEqual(fixture.ran, [{ name: 'tv', command: 'on' }]);

  clock = service + 10000;
  for (const [changes, count] of [[{ tv: { autoOn: true, leadMinutes: 0 } }, 1], [{ tv: { autoOn: false } }, 0], [{ pco: {} }, 0]]) {
    const other = boot(changes);
    await other.kiosk.tick();
    assert.equal(other.fixture.ran.length, count);
  }
});

test('a scheduled restart happens once in its minute, on dedicated kiosks only', async () => {
  let clock = new Date(2026, 7, 9, 4, 29, 50).getTime();
  const create = (cron, canReboot = true) => createKiosk({ config: { reboot: { cron } }, device: { canReboot }, now: () => clock });
  const fixture = create('30 4 * * *'), invalid = create('99 99 * * *'), desktop = create('30 4 * * *', false);
  const kiosks = [fixture, invalid, desktop].map(item => item.boot());
  for (let i = 0; i < 4; i += 1) {
    for (const kiosk of kiosks) await kiosk.tick();
    clock += 25000;
  }
  assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
  assert.deepEqual([...invalid.ran, ...desktop.ran], []);
});

const release = (tag, prerelease = false) => ({ tag_name: tag, prerelease, html_url: 'https://example.com/elsewhere', published_at: '2026-01-01T00:00:00Z' });

test('versions compare by date and beta number', () => {
  for (const [left, right, order] of [['0.2.0', '0.1.0', 1], ['0.10.0', '0.9.0', 1], ['junk', '0.1.0', 0], ['2026.8.4', '2026.8.5', -1], ['2026.8.10', '2026.8.9', 1],
    ['v2026.9.1', '2026.8.4', 1], ['2026.8.5-beta', '2026.8.4', 1], ['2026.8.5-beta.2', '2026.8.5-beta.1', 1], ['2026.8.5-beta.10', '2026.8.5-beta.9', 1],
    ['2026.8.5', '2026.8.5-beta.2', 1], ['2026.8.5-beta.2', '2026.8.5', -1], ['2026.8.5-beta.2', '2026.8.5-beta.2', 0]]) {
    assert.equal(compareVersions(left, right), order, `${left} ${right}`);
  }
});

test('betas are offered only when asked for', async () => {
  const check = (options, status, body) => {
    const urls = [];
    return getUpdateInfo({ repo: 'x/repo', version: '2026.8.4', ...options, fetch: async url => { urls.push(url); return { status, ok: status < 300, json: async () => body }; } }).then(info => ({ ...info, url: urls[0] }));
  };
  const stable = await check({}, 200, release('v2026.8.5'));
  assert.equal(stable.url, 'https://api.github.com/repos/x/repo/releases/latest');
  assert.deepEqual([stable.updateAvailable, stable.latestVersion, stable.prerelease], [true, '2026.8.5', false]);
  assert.equal(stable.releaseUrl, 'https://github.com/x/repo/releases/tag/v2026.8.5');
  assert.equal((await check({}, 200, release('2026.8.4'))).updateAvailable, false);
  const beta = await check({ includePrereleases: true, version: '2026.8.5-beta.1' }, 200, [release('2026.8.5-beta.2', true), release('2026.8.4')]);
  assert.deepEqual([beta.updateAvailable, beta.latestVersion, beta.prerelease], [true, '2026.8.5-beta.2', true]);
  assert.equal((await check({}, 404)).updateAvailable, false);
  assert.equal((await check({}, 200, release('$(reboot)'))).latestVersion, null);
  await assert.rejects(check({}, 500));
});

test('an update installs the version that was offered', async () => {
  let latest = [200, release('2026.8.6')];
  const create = canUpdate => createKiosk({ device: { canUpdate }, releases: () => latest });
  const fixture = create(true);
  const kiosk = fixture.boot();
  const { version, latestVersion, updateAvailable, canApplyUpdate } = (await kiosk.local('update/status')).data;
  assert.deepEqual([version, latestVersion, updateAvailable, canApplyUpdate], ['2026.8.5', '2026.8.6', true, true]);
  assert.equal((await kiosk.local('update/progress')).data.state, 'idle');
  assert.equal((await kiosk.local('update', { version: '1.0.0' })).data.version, '2026.8.6');
  assert.deepEqual(fixture.ran, [{ name: 'update', version: '2026.8.6' }]);
  fixture.storage.set('host.update', '{"state":"downloading","progress":15}');
  assert.deepEqual((await kiosk.local('update/progress')).data, { state: 'downloading', progress: 15, message: '', version: null, updatedAt: null });
  fixture.storage.set('host.update', 'half a fi');
  assert.equal((await kiosk.local('update/progress')).data.state, 'idle');
  assert.equal((await kiosk.phone()('update', {})).status, 401);

  latest = [200, release('2026.8.5')];
  assert.equal((await kiosk.local('update', {})).status, 409);
  latest = [500, {}];
  assert.equal((await kiosk.local('update/status')).status, 502);
  latest = [200, release('2026.8.6')];
  const desktop = create(false);
  const refused = await desktop.boot().local('update', {});
  assert.deepEqual([refused.status, refused.data.releaseUrl], [409, 'https://github.com/example/kiosk/releases']);
  assert.deepEqual(desktop.ran, []);
});
