'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

test('a malformed settings change cannot enable a switch, schedule a restart or partially save', async () => {
  const fixture = createKiosk();
  const kiosk = fixture.boot();
  const original = { tvAutoOn: false, tvLeadMinutes: 25, rebootCron: null, updatePrereleases: false };
  assert.deepEqual((await kiosk.local('settings', original)).data, original);
  const saved = fixture.config();
  for (const body of [
    { tvAutoOn: 'false' }, { tvAutoOn: null }, { tvAutoOn: 1 },
    { tvAutoOn: true, rebootCron: ['* * * * *'] }, { rebootCron: false },
    { tvLeadMinutes: 0, updatePrereleases: 'false' }, { updatePrereleases: [] },
    { tvAutoOn: true, tvLeadMinutes: 0.5 }, null, ['tvAutoOn'], 'false',
  ]) {
    const response = await kiosk.local('settings', body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.ok(response.data.error);
    assert.equal(fixture.config(), saved, 'the host must not write a configuration on failure');
  }
  assert.deepEqual((await kiosk.local('settings', {})).data, original);
});

test('a saved midnight restart survives a fresh host and can be disabled without changing other settings', async () => {
  let time = new Date(2026, 7, 9, 0, 0).getTime();
  const fixture = createKiosk({ device: { canReboot: true }, now: () => time });
  const enabled = await fixture.boot().local('settings', { tvLeadMinutes: 0, rebootCron: ' 00:00 ', updatePrereleases: true });
  assert.equal(enabled.data.rebootCron, '0 0 * * *');
  const kiosk = fixture.boot();
  await kiosk.tick();
  await kiosk.tick();
  assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
  const disabled = await kiosk.local('settings', { rebootCron: null });
  assert.deepEqual(disabled.data, { tvAutoOn: false, tvLeadMinutes: 0, rebootCron: null, updatePrereleases: true });
  time = new Date(2026, 7, 10, 0, 0).getTime();
  await fixture.boot().tick();
  assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
});

test('a failed settings write leaves the running restart schedule and the saved file unchanged', async () => {
  const fixture = createKiosk({ device: { canReboot: true }, now: () => new Date(2026, 7, 9, 6, 0).getTime() });
  const kiosk = fixture.boot();
  assert.equal((await kiosk.local('settings', { rebootCron: '06:00' })).status, 200);
  fixture.storage.set = () => { throw new Error('Disk full'); };
  assert.equal((await kiosk.local('settings', { rebootCron: null })).status, 502);
  assert.equal(fixture.config().reboot.cron, '0 6 * * *');
  await kiosk.tick();
  assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
});

test('changing the lead uses the cached rehearsal and retries a failed HDMI command once it is due', async t => {
  const mock = await startMockPco();
  t.after(() => mock.close());
  const rehearsal = Date.parse('2026-08-08T18:00:00-05:00');
  let time = rehearsal - 600 * 60000;
  let ready = false;
  const fixture = createKiosk({
    config: { pco: { apiKey: 'synthetic' }, services: [{ id: 'a', serviceId: '90197325', serviceTypeId: '10' }] },
    device: { cec: true }, commands: { tv: () => ({ ok: ready }) },
    now: () => time, pcoBase: `http://127.0.0.1:${mock.port}/services/v2`,
  });
  const kiosk = fixture.boot();
  await kiosk.local('settings', { tvAutoOn: true });
  await kiosk.tick();
  assert.deepEqual(fixture.ran, []);
  await kiosk.local('settings', { tvLeadMinutes: 600 });
  await kiosk.tick();
  ready = true;
  time += 30000;
  await kiosk.tick();
  await kiosk.tick();
  assert.deepEqual(fixture.ran, [{ name: 'tv', command: 'on' }, { name: 'tv', command: 'on' }]);
  assert.equal(mock.requestedPaths.filter(path => path.includes('/plan_times')).length, 1);
});
