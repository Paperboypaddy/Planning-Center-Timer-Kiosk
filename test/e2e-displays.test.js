'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

test('a screenless kiosk follows two sleeping TVs through a hold, restart and wake-up', async t => {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access' });
  t.after(() => mock.close());
  const radio = { bluetooth: true, uptime: 0, addresses: [{ device: 'eth0', address: '192.0.2.7', prefix: 24 }] };
  const started = Date.now();
  const fixture = createKiosk({ pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2',
    now: () => started + radio.uptime, device: { headless: true, setup: 'auto' }, radio });
  let host = fixture.boot();
  await host.watch();
  const beside = host.phone('bluetooth', 'bluetooth');
  const owner = { username: 'Director', password: 'synthetic-password' };
  assert.equal((await beside('auth/status')).data.nearbySetup, true);
  assert.equal((await beside('auth/setup', owner)).status, 200);
  await host.watch();

  let phone = host.phone();
  async function request(route, body) {
    const { status, data } = await phone(route, body);
    assert.equal(status, 200, route + ' ' + (data.error || ''));
    return data;
  }
  await request('auth/login', owner);
  const state = new URL((await request('pco/oauth/start', {})).url).searchParams.get('state');
  await request('pco/oauth/finish', { state, code: 'sample' });
  const { created: [{ id }] } = await request('pco/import', { planIds: ['90197325'] });
  async function enroll(name, peer) {
    const { address, code } = await request('displays/enroll', { name });
    assert.equal(address, 'https://192.0.2.7:8443');
    const { token } = (await host.phone(peer)('tv-display/enroll', { code })).data;
    return async () => {
      const { data } = await host.phone(peer)('tv-display/snapshot', undefined,
        { headers: { authorization: 'Bearer ' + token } });
      assert.equal(data.display, name);
      return data;
    };
  }
  const stage = await enroll('Stage', '192.0.2.20');
  const lobby = await enroll('Lobby', '192.0.2.21');
  async function checkScreens(names) {
    const { displays } = await request('displays');
    assert.deepEqual(displays.filter(d => d.connected).map(d => d.name), names);
    const connected = names.length > 0;
    for (const route of ['health', 'state']) assert.equal((await request(route)).kiosk.connected, connected, route);
    for (const route of ['timer', 'tv/status']) assert.equal((await request(route)).connected, connected, route);
  }

  await checkScreens([]);
  await stage();
  const loaded = await request('timer', { revision: (await request('timer')).revision, action: 'load', id });
  const running = await request('timer', { revision: loaded.revision, action: 'start' });
  radio.uptime += 4000;
  assert.equal((await lobby()).deadline, running.deadline);
  await checkScreens(['Stage', 'Lobby']);
  radio.uptime += 6000;
  await checkScreens(['Lobby']);
  radio.uptime += 4000;
  await checkScreens([]);
  const held = await request('timer', { revision: running.revision, action: 'hold' });
  const cue = await request('timer', { revision: held.revision, action: 'cue', text: 'Wait here' });

  host = fixture.boot();
  phone = host.phone();
  await request('auth/login', owner);
  await checkScreens([]);
  radio.uptime += 60000;
  const picture = await lobby();
  assert.equal(picture.hold, true);
  assert.equal(picture.remaining, 46000);
  assert.equal(picture.view.cue, 'Wait here');
  await checkScreens(['Lobby']);
  assert.deepEqual((await stage()).view, picture.view);
  await checkScreens(['Stage', 'Lobby']);
  const released = await request('timer', { revision: cue.revision, action: 'releaseHold' });
  const resumed = await request('timer', { revision: released.revision, action: 'start' });
  assert.equal(resumed.deadline, resumed.now + 46000);
  assert.equal((await stage()).deadline, resumed.deadline);
  assert.equal((await lobby()).deadline, resumed.deadline);
});
