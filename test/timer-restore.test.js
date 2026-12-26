'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const restoreTimer = require('../server/timer-restore');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');
const { tvFixture } = require('./helpers/tv-fixture');

const file = 'host.timer.json';
const start = Date.parse('2030-01-01T10:00:00Z');
const order = [
  { title: 'Welcome', seconds: 30 },
  { title: 'Reading', seconds: 60, excluded: ['early'] },
  { title: 'Reading', seconds: 90 },
];
const saved = {
  revision: 'saved', id: 'morning', name: 'Morning', times: [{ id: 'early', startsAt: new Date(start).toISOString() }],
  index: 1, remaining: 12345, deadline: null, order, items: [order[0], order[2]], itemSlots: [0, 2],
};

test('only a timer from before service history is eligible for a first checkpoint', () => {
  const automatic = { ...saved, schedule: 'early', items: null };
  const clock = () => ({ items: saved.items, itemSlots: saved.itemSlots });
  const restore = changes => restoreTimer(JSON.stringify({ ...automatic, ...changes }), clock);
  const legacy = restore({ itemSlots: undefined });
  assert.equal(legacy.run, undefined);
  assert.deepEqual(legacy.itemSlots, [0, 2]);
  for (const changes of [{}, { run: null, itemSlots: undefined }, { run: false }, { run: { items: null } }]) {
    const recovered = restore(changes);
    assert.equal(recovered.run, null);
    assert.deepEqual(recovered.items, saved.items);
  }
});

test('a checkpoint for a different service or order leaves the current display and file intact', async () => {
  const fixture = createKiosk({ now: () => start });
  const items = order.map(item => ({ title: item.title, plannedSeconds: item.seconds, actualMs: 3000 }));
  const run = { id: 'old-run', serviceId: saved.id, checkpointAt: start, items };
  for (const damage of [{ serviceId: 'evening' }, { items: [items[0], items[2], items[1]] }]) {
    const raw = JSON.stringify({ ...saved, run: { ...run, ...damage } });
    fixture.storage.set(file, raw);
    const kiosk = fixture.boot();
    assert.equal(kiosk.display().title, 'Reading');
    const { active } = (await kiosk.local('timer/history')).data;
    assert.equal(active.partial, true);
    assert.equal(active.actualMs, 0);
    assert.equal(fixture.timerFile(), raw);
  }
});

test('undo must belong to this plan and use time accounted for by this run', async () => {
  const fixture = createKiosk({ now: () => start });
  const items = order.map(item => ({ title: item.title, plannedSeconds: item.seconds, actualMs: 3000 }));
  const run = { id: 'active-run', serviceId: saved.id, checkpointAt: start, items };
  const fields = { ...saved, deadline: start + 9000 };
  const undo = { action: 'pause', fields, interruptedAt: start };
  for (const damage of [
    { fields: { ...fields, id: 'evening' } },
    { fields: { ...fields, planHash: 'different' } },
    { fields: { ...fields, order: [order[0], order[2], order[1]] } },
    { automatic: { index: 0, elapsed: 'bad' } },
    { interruptedAt: 'unknown' }, { playedMs: -1 }, { playedMs: 3001 },
    { playedMs: 0, fields: { ...fields, index: -1 } },
  ]) {
    const raw = JSON.stringify({ ...saved, run, undo: { ...undo, ...damage } });
    fixture.storage.set(file, raw);
    const kiosk = fixture.boot();
    assert.equal((await kiosk.local('timer')).data.canUndo, false);
    assert.equal((await kiosk.local('timer', { action: 'undo', revision: 'saved' })).status, 400);
    assert.equal((await kiosk.local('timer/history')).data.active.id, run.id);
    assert.equal(kiosk.display().remaining, saved.remaining);
    assert.equal(fixture.timerFile(), raw);
  }
  // A different selection from the same original order remains undoable.
  const previous = { ...fields, index: 0, itemSlots: [0, 1, 2] };
  fixture.storage.set(file, JSON.stringify({ ...saved, run, undo: { ...undo, action: 'jump', fields: previous } }));
  const kiosk = fixture.boot();
  assert.equal((await kiosk.local('timer', { action: 'undo', revision: 'saved' })).status, 200);
  assert.equal(kiosk.display().title, 'Welcome');
});

test('a truncated timer boots idle and stays untouched until a new plan loads successfully', async t => {
  const pco = await startMockPco();
  t.after(() => { pco.server.closeAllConnections(); return pco.close(); });
  const fixture = createKiosk({ pcoBase: 'http://127.0.0.1:' + pco.port + '/services/v2',
    config: { pco: { apiKey: 'synthetic' }, services: [{ id: 'morning', name: 'Morning', serviceId: '90197325', serviceTypeId: '10' }] } });
  const broken = '{"revision":"saved","items":[';
  fixture.storage.set(file, broken);
  fixture.storage.set(file + '.tmp', JSON.stringify(saved));
  const kiosk = fixture.boot();
  const { revision } = (await kiosk.local('timer')).data;
  assert.ok(revision);
  assert.equal(kiosk.display().active, false);
  assert.equal((await kiosk.local('timer', { revision, action: 'load', id: 'missing' })).status, 404);
  assert.equal(fixture.timerFile(), broken);
  assert.equal(fixture.storage.get(file + '.tmp'), JSON.stringify(saved));
  const loaded = await kiosk.local('timer', { revision, action: 'load', id: 'morning' });
  assert.equal(loaded.status, 200);
  assert.equal(fixture.boot().display().title, 'Welcome');
  assert.equal(fixture.storage.has(file + '.tmp'), false);
});

test('a timer file read error starts idle and leaves the committed timer available for the next boot', async () => {
  const fixture = createKiosk({ now: () => start });
  const raw = JSON.stringify(saved);
  const { storage } = fixture;
  storage.set(file, raw);
  storage.get = function (name) {
    if (name === file) throw new Error('Timer storage is unavailable');
    return Map.prototype.get.call(this, name);
  };

  const kiosk = fixture.boot();
  assert.equal(kiosk.display().active, false);
  assert.equal((await kiosk.local('timer', { revision: saved.revision, action: 'start' })).status, 409);

  delete storage.get;
  assert.equal(fixture.timerFile(), raw);
  assert.equal(fixture.boot().display().title, 'Reading');
});

test('unusable selections keep good events and completed runs but reject stale controls', async () => {
  const event = { action: 'load', at: start };
  const run = { id: 'previous', plannedSeconds: 90, actualMs: 91000 };
  for (const damage of [{ index: 5 }, { remaining: 'unknown' }, { deadline: 1e100 }, { order: [null] },
    { itemSlots: [2, 0] }, { schedule: 'early', times: [null] }]) {
    const fixture = createKiosk();
    const raw = JSON.stringify({ ...saved, ...damage, events: [event, null], history: [run, {}] });
    fixture.storage.set(file, raw);
    const kiosk = fixture.boot();
    assert.equal(kiosk.display().active, false);
    assert.equal((await kiosk.local('timer', { revision: 'saved', action: 'start' })).status, 409);
    assert.deepEqual((await kiosk.local('timer/events')).data.events, [event]);
    assert.deepEqual((await kiosk.local('timer/history')).data, { active: null, runs: [run] });
    assert.equal((await kiosk.local('timer/history/summary')).data.varianceMs, 1000);
    assert.equal(fixture.timerFile(), raw);
  }
});

test('a held selection rebuilds its filtered items despite a damaged checkpoint and undo', async () => {
  const fixture = createKiosk({ now: () => start });
  const raw = JSON.stringify({ ...saved, items: [null], hold: { at: start - 5000, by: 'Operator' },
    deadline: start + 99999, cue: { text: 'Stand by' }, run: { items: {} }, undo: { fields: {} } });
  fixture.storage.set(file, raw);
  const kiosk = fixture.boot();
  assert.equal(kiosk.display().view.message, 'Emergency hold · Stand by');
  assert.equal(kiosk.display().cue, 'Stand by');
  const timer = (await kiosk.local('timer')).data;
  assert.deepEqual(timer.items, saved.items);
  assert.equal(timer.deadline, null);
  assert.equal(timer.remaining, saved.remaining);
  assert.equal((await kiosk.local('timer/history')).data.active.partial, true);
  assert.equal(fixture.timerFile(), raw);
  const release = await kiosk.local('timer', { revision: timer.revision, action: 'releaseHold' });
  assert.equal(release.status, 200);
  const paused = fixture.boot().display();
  assert.equal(paused.view.message, 'Paused');
  assert.equal(paused.remaining, saved.remaining);
});

test('automatic playback can recover offline from the published order without a cached selection', async () => {
  const fixture = createKiosk({ now: () => start + 35000 });
  const raw = JSON.stringify({ ...saved, schedule: 'early', items: null, index: null,
    events: {}, history: {}, undo: { action: 'jump', fields: { ...saved, index: 99 } } });
  fixture.storage.set(file, raw);
  const kiosk = fixture.boot();
  const display = kiosk.display([]);
  assert.equal(display.title, 'Reading');
  assert.equal(display.deadline, start + 120000);
  assert.equal((await kiosk.local('timer')).data.canUndo, false);
  assert.equal((await kiosk.local('timer', { revision: 'saved', indexAtClick: 1, action: 'undo' })).status, 400);
  assert.equal(fixture.timerFile(), raw);
});

test('automatic playback falls back to the published start after a damaged join marker', async () => {
  const fixture = createKiosk({ now: () => start + 40000 });
  for (const damage of [{ itemRunStartedAt: 'unavailable' }, { itemElapsedMs: -1 }]) {
    fixture.storage.set(file, JSON.stringify({ ...saved, schedule: 'early', joinedIndex: 1,
      itemElapsedMs: 0, itemRunStartedAt: start + 35000, ...damage }));
    const kiosk = fixture.boot();
    const manual = await kiosk.local('timer', { revision: 'saved', indexAtClick: 1, action: 'timingMode', mode: 'duration' });
    assert.equal(manual.status, 200);
    assert.equal(manual.data.itemElapsedMs, 10000);
    assert.equal(manual.data.remaining, 80000);
    assert.equal(fixture.boot().display().deadline, start + 120000);
  }
});

test('a broken elapsed marker falls back to the running deadline through pause and mode changes', async () => {
  const fixture = createKiosk({ now: () => start + 40000 });
  fixture.storage.set(file, JSON.stringify({ ...saved, deadline: start + 120000, itemElapsedMs: 1000,
    itemRunStartedAt: 'unavailable', planTimeId: 'early', timingMode: 'schedule', starts: ['bad'],
    times: [{ id: {}, startsAt: saved.times[0].startsAt }, { id: 'invalid', startsAt: '?' }, ...saved.times] }));
  const { local } = fixture.boot();
  const current = (await local('timer')).data;
  assert.deepEqual(current.times, saved.times);
  assert.deepEqual(current.starts, [start, start + 30000]);
  const paused = (await local('timer', { revision: current.revision, action: 'pause' })).data;
  assert.equal(paused.itemElapsedMs, 10000);
  assert.equal(paused.remaining, 80000);
  const manual = (await local('timer', { revision: paused.revision, action: 'timingMode', mode: 'duration' })).data;
  assert.equal(manual.remaining, 80000);
});

test('a countdown from before automatic schedules still runs before the first item', async () => {
  const fixture = createKiosk({ now: () => start - 8000 });
  fixture.storage.set(file, JSON.stringify({ revision: 'old', id: 'morning', name: 'Morning',
    items: order, times: saved.times, index: -1, remaining: 30000, deadline: start }));
  const kiosk = fixture.boot();
  assert.equal(kiosk.display().title, 'Service starts in');
  const paused = (await kiosk.local('timer', { revision: 'old', action: 'pause' })).data;
  assert.equal(paused.remaining, 8000);
  const restored = (await fixture.boot().local('timer', { revision: paused.revision, action: 'undo' })).data;
  assert.equal(restored.index, -1);
  assert.equal(restored.deadline, start);
});

test('a missing manual start never moves the countdown to a different service on restart', async () => {
  const fixture = createKiosk({ now: () => start });
  fixture.storage.set(file, JSON.stringify({ ...saved, timingMode: 'schedule', planTimeId: 'missing',
    itemElapsedMs: 15000, itemRunStartedAt: start - 50000 }));
  const { local } = fixture.boot();
  const timer = (await local('timer')).data;
  assert.equal(timer.timingMode, 'duration');
  const resumed = (await local('timer', { revision: timer.revision, action: 'start' })).data;
  assert.equal(resumed.deadline, start + saved.remaining);
  assert.equal(resumed.itemElapsedMs, 15000);
});

test('the portable bundle starts with an empty or non-object timer file', () => {
  const { boot, storage } = tvFixture();
  for (const raw of ['', 'null', '[]', '"broken"']) {
    storage.set(file, raw);
    assert.equal(JSON.parse(boot().serviceTimerDisplay('[]')).active, false);
    assert.equal(storage.get(file), raw);
  }
});

test('malformed display fields do not prevent native clients from reading a valid timer', async () => {
  const fixture = createKiosk({ now: () => start });
  fixture.storage.set(file, JSON.stringify({ ...saved, deadline: start + 10000,
    name: {}, remaining: 'broken', warning: 'one minute', showNext: [], starts: {}, cue: { text: [] } }));
  const kiosk = fixture.boot();
  const screen = kiosk.display();
  assert.equal(screen.title, 'Reading');
  assert.equal(screen.deadline - screen.now, 10000);
  assert.equal(screen.warning, 60);
  assert.equal(screen.view.eyebrow, 'Service Timer');
  assert.equal(screen.cue, null);
  // Running snapshots derive a fresh numeric remainder from the surviving deadline.
  assert.equal(screen.remaining, 10000);
  assert.equal((await kiosk.local('timer')).data.starts, undefined);
  const paused = await kiosk.local('timer', { action: 'pause', revision: 'saved' });
  assert.equal(paused.data.remaining, 10000);
});

test('a saved boolean hold remains a hold for screens and controls', async () => {
  const fixture = createKiosk({ now: () => start });
  fixture.storage.set(file, JSON.stringify({ ...saved, hold: true }));
  const kiosk = fixture.boot();
  assert.equal(kiosk.display().hold, true);
  assert.deepEqual((await kiosk.local('timer')).data.hold, {});
  assert.equal((await kiosk.local('timer', { action: 'start', revision: 'saved' })).status, 409);
});

test('a plan saved by an older kiosk counts as changed only when the plan is', async () => {
  const pco = await startMockPco({ requiredAuth: 'synthetic-access' });
  try {
    const kiosk = createKiosk({ pcoBase: `http://127.0.0.1:${pco.port}/services/v2` });
    let host = kiosk.boot();
    await host.local('auth/setup', { username: 'owner', password: 'synthetic-password' });
    const { url } = (await host.local('pco/oauth/start', {})).data;
    await host.local('pco/oauth/finish', { code: 'synthetic', state: new URL(url).searchParams.get('state') });
    const { id } = (await host.local('pco/import', { planIds: ['90197325'] })).data.created[0];
    const { revision } = (await host.local('timer')).data;
    assert.equal((await host.local('timer', { action: 'load', id, revision })).status, 200);
    const saved = JSON.parse(kiosk.timerFile());
    for (const edit of [items => items, items => [{ ...items[0], seconds: items[0].seconds + 1 }, ...items.slice(1)]]) {
      const order = edit(saved.order.map(({ id: itemId, ...item }) => item));
      const planHash = createHash('sha256').update(JSON.stringify({ items: order, times: saved.times })).digest('hex');
      kiosk.storage.set('host.timer.json', JSON.stringify({ ...saved, order, items: order, planHash, run: undefined }));
      host = kiosk.boot();
      const { loaded, changed } = (await host.local('timer/plan/check?id=' + id)).data;
      assert.deepEqual({ loaded, changed }, { loaded: true, changed: order[0].seconds !== saved.order[0].seconds });
    }
  } finally { await pco.close(); }
});
