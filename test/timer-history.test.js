'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

const start = Date.parse('2026-08-09T14:00:00Z');

function legacyKiosk(now, overrides = {}) {
  const kiosk = createKiosk({ now });
  const items = [{ title: 'Reading', seconds: 60 }];
  kiosk.storage.set('host.timer.json', JSON.stringify({
    revision: 'old', id: 'morning', name: 'Morning', items, order: items,
    times: [], index: 0, deadline: start + 10000, remaining: 60000, ...overrides,
  }));
  return kiosk;
}

test('a running timer from before service history keeps its first partial run across restarts', async () => {
  let now = start;
  const kiosk = legacyKiosk(() => now);
  const first = kiosk.boot();
  const { active } = (await first.local('timer/history')).data;
  assert.equal(active.partial, true);
  assert.equal(active.openedAt, start);
  assert.equal(active.actualMs, 0);
  assert.equal(active.startedAt, null);

  // No operator command saved the new run before this restart.
  now += 12500;
  const second = kiosk.boot();
  const resumed = (await second.local('timer/history')).data.active;
  assert.equal(resumed.id, active.id);
  assert.equal(resumed.startedAt, start);
  assert.equal(resumed.actualMs, 12500);
  const timer = (await second.local('timer')).data;
  assert.equal(timer.deadline, start + 10000);
  assert.equal(timer.revision, 'old');
  assert.deepEqual((await second.local('timer/events')).data.events, []);
  assert.equal((await second.local('deselect', {})).status, 200);
  assert.deepEqual((await kiosk.boot().local('timer/history')).data, {
    active: null, runs: [{ ...resumed, endedAt: now, reason: 'deselect' }],
  });
});

test('restoring a legacy schedule keeps its first checkpoint across an idle restart', async () => {
  let now = start;
  const kiosk = legacyKiosk(() => now, {
    schedule: 'early', times: [{ id: 'early', startsAt: new Date(start).toISOString() }],
  });
  const before = (await kiosk.boot().local('timer/history')).data.active;
  now += 5000;
  const after = (await kiosk.boot().local('timer/history')).data.active;
  assert.equal(after.id, before.id);
  assert.equal(after.actualMs, 5000);
});

test('a failed checkpoint write leaves the old timer intact and retries on the next command', async () => {
  let now = start;
  const kiosk = legacyKiosk(() => now);
  const original = kiosk.timerFile();
  let writes = 0;
  kiosk.storage.set = function (name, value) {
    if (name === 'host.timer.json') {
      writes++;
      throw new Error('Storage full');
    }
    return Map.prototype.set.call(this, name, value);
  };
  const { local } = kiosk.boot();
  assert.equal(writes, 1);
  assert.equal(kiosk.timerFile(), original);
  const { active } = (await local('timer/history')).data;
  now += 3000;
  assert.equal((await local('timer', { action: 'pause', revision: 'old' })).status, 502);
  assert.equal(kiosk.timerFile(), original);
  delete kiosk.storage.set;
  now += 4000;
  assert.equal((await local('timer', { action: 'pause', revision: 'old' })).status, 200);
  now += 5000;
  const second = kiosk.boot();
  const resumed = (await second.local('timer/history')).data.active;
  assert.equal(resumed.id, active.id);
  assert.equal(resumed.actualMs, 7000);
  assert.deepEqual((await second.local('timer/events')).data.events.map(event => event.action), ['pause']);
});

test('a manual timer saved after following a service retains its filtered order after upgrade', async () => {
  const order = [
    { title: 'Reading', seconds: 30, excluded: ['early'] },
    { title: 'Reading', seconds: 30, excluded: ['late'] },
    { title: 'Closing', seconds: 20 },
  ];
  let now = start;
  const kiosk = legacyKiosk(() => now, {
    // The old manual takeover saved the filtered list with no original indices.
    // The nearest service at reboot now has a different reading.
    order, items: order.slice(1),
    times: [{ id: 'early', startsAt: new Date(start - 3600000).toISOString() },
      { id: 'late', startsAt: new Date(start).toISOString() }],
  });
  kiosk.boot();
  now += 5000;
  const { local } = kiosk.boot();
  const { active } = (await local('timer/history')).data;
  assert.equal(active.planTimeId, 'early');
  assert.deepEqual(active.items.map(item => item.plannedSeconds), [0, 30, 20]);
  assert.deepEqual(active.items.map(item => item.actualMs), [0, 5000, 0]);
  assert.equal((await local('timer', { action: 'jump', index: 1, revision: 'old' })).status, 200);
  now += 1000;
  const updated = (await local('timer/history')).data.active;
  assert.deepEqual(updated.items.map(item => item.actualMs), [0, 5000, 1000]);
});

test('schedule history counts each interval once across clock corrections and restarts', async () => {
  const order = [
    { title: 'Doors', pre: true, seconds: 5 },
    { title: 'Reading', seconds: 10 },
    { title: 'Announcements', seconds: 30, excluded: ['early'] },
    { title: 'Stage note', seconds: 0 },
    { title: 'Music', seconds: 15 },
  ];
  let now = start - 20000;
  const kiosk = legacyKiosk(() => now, {
    order, items: order, schedule: 'early',
    times: [{ id: 'early', startsAt: new Date(start).toISOString() }],
  });
  const { local } = kiosk.boot();
  assert.equal((await local('timer/history')).data.active.actualMs, 0);
  now = start + 12000;
  const saved = await local('timer', { action: 'display', revision: 'old' });
  assert.equal(saved.status, 200);
  const checkpoint = (await local('timer/history')).data.active;
  assert.deepEqual(checkpoint.items.map(item => item.actualMs), [5000, 10000, 0, 0, 2000]);

  // A second display command arrives while the wall clock is behind.
  now = start + 7000;
  assert.equal((await local('timer', { action: 'display', revision: saved.data.revision })).status, 200);
  assert.equal((await local('timer/history')).data.active.actualMs, checkpoint.actualMs);
  now = start + 27000;
  const { active } = (await kiosk.boot().local('timer/history')).data;
  assert.equal(active.startedAt, start - 5000);
  assert.deepEqual(active.items.map(item => item.actualMs), [5000, 10000, 0, 0, 17000]);
  assert.equal(active.plannedSeconds, 30);
  assert.equal(active.actualMs, 32000);
  assert.equal(active.varianceMs, 2000);
});

test('manual history continues after a clock reset while running or paused', async () => {
  let now = start;
  const kiosk = legacyKiosk(() => now);
  const { local } = kiosk.boot();
  now += 3000;
  const saved = await local('timer', { action: 'display', revision: 'old' });
  assert.equal(saved.status, 200);

  // An hour back should not stop measurement until the old clock catches up.
  now -= 3600000;
  const reset = await local('timer', { action: 'display', revision: saved.data.revision });
  assert.equal(reset.status, 200);
  now += 4000;
  const paused = await local('timer', { action: 'pause', revision: reset.data.revision });
  assert.equal(paused.status, 200);
  assert.equal((await local('timer/history')).data.active.actualMs, 7000);

  now -= 3600000;
  const resumed = await local('timer', { action: 'start', revision: paused.data.revision });
  assert.equal(resumed.status, 200);
  now += 5000;
  assert.equal((await local('timer/history')).data.active.actualMs, 12000);
});

test('manual takeover begins measuring immediately after a clock reset', async () => {
  let now = start;
  const kiosk = legacyKiosk(() => now, {
    schedule: 'early', times: [{ id: 'early', startsAt: new Date(start - 3600000).toISOString() }],
  });
  const { local } = kiosk.boot();
  now -= 3600000;
  const jump = await local('timer', { action: 'jump', index: 0, indexAtClick: 0, revision: 'old' });
  assert.equal(jump.status, 200);
  assert.equal(jump.data.schedule, null);
  now += 4000;
  assert.equal((await local('timer/history')).data.active.actualMs, 4000);
});

test('only the newest 100 runs and 250 actions survive, including in the summary', async () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    id: 'run-' + i, plannedSeconds: 10, actualMs: i === 0 ? 30000 : 10000,
  }));
  const events = Array.from({ length: 250 }, (_, i) => ({ id: 'event-' + i, action: 'start' }));
  const kiosk = legacyKiosk(() => start, { history, events });
  assert.equal((await kiosk.boot().local('deselect', {})).status, 200);
  const { local } = kiosk.boot();
  const { runs } = (await local('timer/history')).data;
  assert.equal(runs.length, 100);
  assert.equal(runs[0].reason, 'deselect');
  assert.equal(runs.at(-1).id, 'run-1');
  assert.deepEqual((await local('timer/history/summary')).data, {
    count: 100, plannedSeconds: 1050, actualMs: 990000, varianceMs: -60000,
  });
  const saved = (await local('timer/events')).data.events;
  assert.equal(saved.length, 250);
  assert.equal(saved[0].runId, runs[0].id);
  assert.equal(saved.at(-1).id, 'event-1');
});

test('history counts only running segments, snapshots replacements and summarizes finished runs', async t => {
  let now = start;
  const pco = await startMockPco({ items: [{ title: 'Welcome', length: 10 }, { title: 'Talk', length: 30 }] });
  t.after(() => pco.close());
  const kiosk = createKiosk({ now: () => now, pcoBase: 'http://127.0.0.1:' + pco.port + '/services/v2',
    config: { pco: { apiKey: 'synthetic' }, services: [
      { id: 'morning', name: 'Morning', serviceId: '90197325', serviceTypeId: '10' },
    ] } });
  let { local } = kiosk.boot();
  const history = async () => (await local('timer/history')).data;
  const summary = async () => (await local('timer/history/summary')).data;
  async function command(action, fields = {}) {
    const { revision } = (await local('timer')).data;
    const result = await local('timer', { action, revision, ...fields });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
  await command('load', { id: 'morning' });
  now += 30000;
  await command('start');
  now += 12500;
  await command('jump', { index: 1 });
  now += 3000;
  await command('pause');
  now += 20000;
  await command('start');
  now += 2750;
  await command('hold');
  now += 12000;
  await command('releaseHold');
  now += 5000;
  const { active } = await history();
  assert.equal(active.startedAt, start + 30000);
  assert.deepEqual(active.items.map(item => item.actualMs), [12500, 5750]);
  assert.equal(active.actualMs, 18250);
  assert.equal(active.varianceMs, -21750);
  assert.deepEqual(await summary(), { count: 0, actualMs: 0, plannedSeconds: 0, varianceMs: 0 });

  await command('load', { id: 'morning' });
  const replacement = await history();
  assert.notEqual(replacement.active.id, active.id);
  assert.equal(replacement.active.startedAt, null);
  assert.deepEqual(replacement.runs, [{ ...active, reason: 'replaced', endedAt: now }]);
  await command('start');
  now += 40000;
  assert.equal((await history()).active.actualMs, 40000);
  now += 30000;
  ({ local } = kiosk.boot());
  assert.equal((await history()).active.actualMs, 70000);
  assert.equal((await local('deselect', {})).status, 200);
  assert.equal((await local('deselect', {})).status, 200);
  const finished = await history();
  assert.equal(finished.active, null);
  assert.deepEqual(finished.runs.map(run => run.id), [replacement.active.id, active.id]);
  assert.deepEqual(finished.runs[1], replacement.runs[0]);
  assert.deepEqual(await summary(), { count: 2, actualMs: 88250, plannedSeconds: 80, varianceMs: 8250 });
});
