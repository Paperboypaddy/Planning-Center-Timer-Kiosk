'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

// Both services start at 1:30 on the day the clock goes back. Planning
// Center sends an explicit offset, independent of the kiosk's time zone.
const first = '2030-11-03T01:30:00-04:00';
const second = '2030-11-03T01:30:00-05:00';
const anchor = Date.parse(second);

function rehearsal(now, { serviceSeconds = 600, excluded = [], elapsedMs = now } = {}) {
  const items = [
    { title: 'Warmup', service_position: 'pre', length: 2400 },
    { title: 'Welcome', length: serviceSeconds },
    { title: 'Exit', service_position: 'post', length: 1200 },
  ];
  const times = [{ id: 'late', attributes: { starts_at: second } },
    { id: 'early', attributes: { starts_at: first } }];
  const included = excluded.map(([item, time]) => ({
    type: 'ItemTime', attributes: { exclude: true },
    relationships: { item: { data: { id: String(item) } }, plan_time: { data: { id: time } } },
  }));
  const data = items.map((attributes, i) => ({ id: String(i), attributes }));
  const fixture = createKiosk({ now, elapsedMs,
    services: ({ pathname }) => [200, pathname.endsWith('/items') ? { data, included } : { data: times }],
    config: { pco: { apiKey: 'test' }, services: [{ id: 'service', name: 'Morning', serviceTypeId: '11', serviceId: '12' }] } });
  let kiosk = fixture.boot();
  const read = async () => (await kiosk.local('timer')).data;
  async function command(action, fields = {}) {
    const { revision, index } = await read();
    const result = await kiosk.local('timer', { action, revision, indexAtClick: index, ...fields });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }
  const load = () => command('load', { id: 'service' });
  const history = async () => (await kiosk.local('timer/history')).data;
  return { load, read, command, history, display: () => kiosk.display().view, restart() { kiosk = fixture.boot(); },
    keepOnlyExit() { data.splice(0, 2); } };
}

test('choose a service in pre-roll over a nearer finished service across the repeated hour', async () => {
  let now = anchor - 2400_001;
  const f = rehearsal(() => now);
  assert.equal((await f.load()).planTimeId, 'early');
  await f.command('timingMode', { mode: 'schedule' });
  now++;
  const loaded = await f.load();
  assert.equal(loaded.planTimeId, 'late');
  assert.equal(loaded.timingMode, 'schedule');
  assert.equal(loaded.remaining, 2400_000);
  assert.equal(loaded.variance.expectedStartAt, anchor);
  assert.equal(loaded.variance.expectedFinishAt, anchor + 600_000);
  f.restart();
  assert.equal((await f.command('start')).deadline, anchor);
});

test('a service still in progress takes priority over another warmup', async () => {
  const f = rehearsal(() => anchor - 900_000, { serviceSeconds: 3000 });
  assert.equal((await f.load()).planTimeId, 'early');
});

test('exclude warmup and unplayable times when selecting a default', async () => {
  const f = rehearsal(() => anchor - 2400_000, { excluded: [[0, 'late']] });
  assert.equal((await f.load()).planTimeId, 'early');
  const other = rehearsal(() => anchor, { excluded: [[0, 'late'], [1, 'late'], [2, 'late']] });
  const loaded = await other.load();
  assert.equal(loaded.planTimeId, 'early');
  assert.equal((await other.command('timingMode', { mode: 'schedule' })).planTimeId, 'early');
});

test('waiting screen distinguishes the countdown to warmup from the service itself', async () => {
  const f = rehearsal(() => Date.parse(first) - 3600_000, { excluded: [[0, 'late']] });
  await f.load();
  await f.command('schedule', { timeId: 'early' });
  assert.equal(f.display().title, 'Pre-service starts in');
  await f.command('schedule', { timeId: 'late' });
  assert.equal(f.display().title, 'Service starts in');
});

test('an emergency hold preserves the item times and the estimate uses the deadline on resume', async () => {
  let now = anchor + 1_000;
  const f = rehearsal(() => now, { excluded: [[0, 'late']] });
  await f.load();
  const automatic = await f.command('schedule', { timeId: 'late' });
  await f.command('hold');
  now += 90_000;
  f.restart();
  const held = await f.read();
  assert.deepEqual(held.starts, automatic.starts);
  assert.equal(held.remaining, 599_000);
  assert.equal(held.variance.varianceMs, 0);
  const released = await f.command('releaseHold');
  assert.equal(released.deadline, null);
  assert.deepEqual(released.starts, automatic.starts);
  assert.equal((await f.command('start')).deadline, anchor + 600_000);
});

test('a paused deadline stays frozen on reselection but finish estimates track missed deadlines', async () => {
  let now = anchor;
  const f = rehearsal(() => now, { excluded: [[0, 'late']] });
  await f.load();
  const mode = { mode: 'schedule', timeId: 'late' };
  await f.command('timingMode', mode);
  await f.command('start');
  now += 5_000;
  const paused = await f.command('pause');
  now += 10_000;
  assert.equal((await f.read()).variance.varianceMs, 0);
  assert.equal((await f.command('timingMode', mode)).remaining, paused.remaining);
  now = anchor + 610_000;
  assert.equal((await f.read()).variance.varianceMs, 10_000);
  assert.equal((await f.command('start')).deadline, anchor + 600_000);
});

test('history uses the actual manual order until a specific service time filters it', async () => {
  let now = anchor;
  const f = rehearsal(() => now, { excluded: [[0, 'late']] });
  const full = await f.load();
  assert.equal(full.planTimeId, 'late');
  assert.equal(full.items[0].title, 'Warmup');
  await f.command('start');
  now += 15_000;
  const { active } = await f.history();
  assert.equal(active.items[0].actualMs, 15_000);
  assert.equal(active.items[0].plannedSeconds, 2400);
  assert.equal(active.plannedSeconds, 4200);
  await f.load();
  f.restart();
  assert.equal((await f.history()).runs[0].plannedSeconds, 4200);

  await f.command('schedule', { timeId: 'late' });
  assert.equal((await f.history()).active.plannedSeconds, 1800);
  await f.command('timingMode', { mode: 'duration' });
  f.restart();
  assert.deepEqual((await f.history()).active.items.map(item => item.plannedSeconds), [0, 600, 1200]);
  await f.command('undo');
  await f.command('schedule', { timeId: 'early' });
  assert.equal((await f.history()).active.plannedSeconds, 4200);
});

test('late automatic playback spends only the time actually played before switching to Full item length', async () => {
  let now = anchor + 120_000;
  const f = rehearsal(() => now, { excluded: [[0, 'late']] });
  await f.load();
  await f.command('jump', { index: 1 });
  await f.command('start');
  now += 20_000;
  await f.command('pause');
  now += 30_000;
  const joined = await f.command('schedule', { timeId: 'late' });
  assert.equal(joined.index, 0);
  assert.equal(joined.deadline, anchor + 600_000);
  now += 5_000;
  await f.command('cue', { text: 'Stand by' });
  f.restart();
  now += 10_000;
  const full = await f.command('timingMode', { mode: 'duration' });
  assert.equal(full.deadline - now, 565_000);
  assert.equal((await f.history()).active.actualMs, 35_000);
});

test('an emergency hold after joining late excludes time before joining and while held', async () => {
  let now = anchor + 100_000;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('schedule', { timeId: 'late' });
  now += 7_000;
  await f.command('hold');
  now += 120_000;
  await f.command('releaseHold');
  const full = await f.command('timingMode', { mode: 'duration' });
  assert.equal(full.remaining, 593_000);
  assert.equal(full.deadline, null);
});

test('undoing Pause resumes the schedule without spending the paused time', async () => {
  let now = anchor + 100_000;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('schedule', { timeId: 'late' });
  now += 7_000;
  await f.command('pause');
  f.restart();
  now += 120_000;
  const resumed = await f.command('undo');
  assert.equal(resumed.deadline, anchor + 600_000);
  now += 3_000;
  const full = await f.command('timingMode', { mode: 'duration' });
  assert.equal(full.deadline - now, 590_000);
  assert.equal((await f.history()).active.actualMs, 10_000);
});

test('undoing a takeover after an item boundary only credits playback of the new item', async () => {
  for (const action of ['pause', 'jump']) {
    let now = anchor - 10_000;
    const f = rehearsal(() => now);
    await f.load();
    await f.command('schedule', { timeId: 'late' });
    now += 5_000;
    await f.command(action, { index: 1 });
    now += 20_000;
    assert.equal((await f.command('undo')).index, 1);
    now += 2_000;
    const full = await f.command('timingMode', { mode: 'duration' });
    const played = action === 'jump' ? 22_000 : 2_000;
    assert.equal(full.deadline - now, 600_000 - played);
    assert.equal((await f.history()).active.items[1].actualMs, played);
  }
});

test('undoing manual control counts elapsed playback across clock corrections', async () => {
  for (const correction of [-90_000, 90_000]) {
    let now = anchor + 100_000, ticks = 0;
    const f = rehearsal(() => now, { elapsedMs: () => ticks });
    await f.load();
    await f.command('schedule', { timeId: 'late' });
    now += 7_000;
    ticks += 7_000;
    await f.command('timingMode', { mode: 'duration' });
    now += 12_000 + correction;
    ticks += 12_000;
    const resumed = await f.command('undo');
    assert.equal(resumed.deadline, anchor + 600_000);
    const full = await f.command('timingMode', { mode: 'duration' });
    assert.equal(full.deadline - now, 581_000);
    assert.equal((await f.history()).active.actualMs, 19_000);
  }
});

test('an automatic transition starts a new item elapsed clock after a late join', async () => {
  let now = anchor - 5_000;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('schedule', { timeId: 'late' });
  now += 15_000;
  await f.command('pause');
  const full = await f.command('timingMode', { mode: 'duration' });
  assert.equal(full.index, 1);
  assert.equal(full.remaining, 590_000);
});

test('manual service finish stays at the actual transition to walkout music, even through overtime and restart', async () => {
  let now = anchor;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('jump', { index: 1 });
  await f.command('start');
  now += 580_000;
  const early = await f.command('jump', { index: 2 });
  assert.equal(early.variance.varianceMs, -20_000);
  now += 40_000;
  const back = await f.command('jump', { index: 1 });
  assert.equal(back.variance.predictedFinishAt, now + 600_000);
  const restored = await f.command('undo');
  assert.equal(restored.variance.predictedFinishAt, anchor + 580_000);
  await f.command('jump', { index: 1 });
  await f.command('jump', { index: 2 });
  now += 1300_000;
  f.restart();
  const late = await f.read();
  assert.ok(late.deadline < now);
  assert.equal(late.variance.varianceMs, 20_000);
  assert.equal(late.variance.predictedFinishAt, anchor + 620_000);
});

test('previewing walkout music before pressing Start does not end a service', async () => {
  let now = anchor;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('jump', { index: 2 });
  now += 700_000;
  await f.command('start');
  now += 30_000;
  assert.equal((await f.command('pause')).variance.varianceMs, 100_000);
});

test('manual takeover during walkout music keeps the service boundary that already passed', async () => {
  let now = anchor;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('schedule', { timeId: 'late' });
  now += 1200_000;
  const held = await f.command('hold');
  assert.equal(held.variance.predictedFinishAt, anchor + 600_000);
  assert.equal(held.variance.estimated, false);
  now += 15_000;
  assert.equal((await f.command('releaseHold')).variance.varianceMs, 0);
});

test('a replacement opening with a post-service item cannot inherit the previous service finish', async () => {
  let now = anchor;
  const f = rehearsal(() => now);
  await f.load();
  await f.command('schedule', { timeId: 'late' });
  now += 750_000;
  f.keepOnlyExit();
  const preview = await f.load();
  assert.equal(preview.items[0].title, 'Exit');
  assert.equal(preview.variance.estimated, true);
  now += 5_000;
  assert.equal((await f.command('start')).variance.predictedFinishAt, now);
});
