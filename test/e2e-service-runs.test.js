'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

// A rehearsal and a Sunday service share an order. A second operator uses the
// kiosk window after a restart. All clock changes are on the synthetic kiosk.
async function weekend(t) {
  const mock = await startMockPco({ requiredAuth: 'synthetic-access', items: [
    { title: 'Welcome', length: 60 }, { title: 'Reading', length: 90 },
  ] });
  t.after(() => mock.close());
  let now = Date.parse('2026-08-08T18:00:00-05:00');
  const fixture = createKiosk({ pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2', now: () => now });
  let host = fixture.boot();
  const local = (...args) => host.local(...args);
  const owner = { username: 'Rehearsal', password: 'synthetic-password' };
  assert.equal((await local('auth/setup', owner)).status, 200);
  const { url } = (await local('pco/oauth/start', {})).data;
  const state = new URL(url).searchParams.get('state');
  assert.equal((await local('pco/oauth/finish', { state, code: 'sample' })).status, 200);
  const { id } = (await local('pco/import', { planIds: ['90197325'] })).data.created[0];
  let client = host.phone();
  assert.equal((await client('auth/login', owner)).status, 200);
  let timer = (await client('timer')).data;
  async function command(action, fields = {}) {
    const result = await client('timer', { action, revision: timer.revision, indexAtClick: timer.index, ...fields });
    assert.equal(result.status, 200, action + ': ' + (result.data.error || ''));
    timer = result.data;
    return timer;
  }
  const load = () => command('load', { id });
  const rehearsal = await load();
  assert.equal(rehearsal.times.find(time => time.id === rehearsal.planTimeId).timeType, 'rehearsal');
  return {
    command, load, rehearsal, advance(ms) { now += ms; }, display: () => host.display(),
    history: async () => (await local('timer/history')).data,
    async idle() {
      assert.equal((await client('deselect', { revision: timer.revision })).status, 200);
      assert.equal(host.display().active, false);
    },
    async restart() {
      host = fixture.boot();
      client = local;
      timer = (await local('timer')).data;
    },
  };
}

test('after rehearsal the next service keeps display preferences but starts with a clean stage', async t => {
  const { command, advance, idle, restart, load, display, history, rehearsal } = await weekend(t);
  const sunday = rehearsal.times.find(time => time.timeType === 'service');
  await command('settings', { seconds: 0, showNext: false });
  await command('cue', { text: 'Rehearsal only' });
  await command('duration', { seconds: 15 });
  await command('start');
  advance(12000);
  await idle();
  advance(Date.parse(sunday.startsAt) - rehearsal.now - 12000);
  await restart();
  const service = await load();
  assert.equal(service.planTimeId, sunday.id);
  assert.equal(service.canUndo, false);
  assert.equal(service.deadline, null);
  assert.equal(service.remaining, 60000);
  assert.equal(display().cue, null);
  assert.equal(display().warning, 0);
  assert.equal(display().view.next, '');
  await command('settings', { seconds: 30, showNext: true });
  assert.equal(display().view.next, 'Next · Reading');
  await command('undo');
  assert.equal(display().view.next, '');
  await command('start');
  advance(45000);
  await idle();
  const { active, runs } = await history();
  assert.equal(active, null);
  assert.deepEqual(runs.map(run => [run.planTimeId, run.actualMs]), [[sunday.id, 45000], [rehearsal.planTimeId, 12000]]);
  assert.notEqual(runs[0].id, runs[1].id);
});

test('undoing a jump after restart gives the first item its unspent custom duration', async t => {
  const { command, advance, restart, history, display } = await weekend(t);
  await command('duration', { seconds: 37 });
  await command('start');
  advance(7000);
  await command('jump', { index: 1 });
  advance(20000);
  await restart();
  const restored = await command('undo');
  assert.equal(display().title, 'Welcome');
  assert.equal(restored.lastAction.undone, 'jump');
  assert.equal(restored.deadline - restored.now, 30000);
  advance(2500);
  // Undoing a cue on a running item should never rewind playback.
  await command('cue', { text: 'Check microphone' });
  advance(5000);
  await command('undo');
  assert.equal(display().remaining, 22500);
  assert.equal(display().cue, null);
  const { active } = await history();
  assert.deepEqual(active.items.map(item => item.actualMs), [14500, 20000]);
});

test('undoing a pause keeps the published deadline and excludes the pause from time played', async t => {
  const { command, advance, history, rehearsal } = await weekend(t);
  await command('timingMode', { mode: 'schedule', timeId: rehearsal.planTimeId });
  const started = await command('start');
  advance(15000);
  await command('pause');
  advance(20000);
  const restored = await command('undo');
  assert.equal(restored.deadline, started.deadline);
  assert.equal(restored.remaining, 25000);
  advance(5000);
  const manual = await command('timingMode', { mode: 'duration' });
  const { active } = await history();
  assert.equal(active.items[0].actualMs, 20000);
  assert.equal(manual.remaining, 40000);
});

test('undoing a manual takeover rejoins the current scheduled item even across a boundary', async t => {
  const { command, advance, history, rehearsal, restart, display } = await weekend(t);
  const { planTimeId } = rehearsal;
  const automatic = await command('schedule', { timeId: planTimeId });
  advance(55000);
  const paused = await command('pause');
  assert.equal(paused.remaining, 5000);
  advance(15000);
  await restart();
  const following = await command('undo');
  assert.equal(following.schedule, planTimeId);
  assert.equal(following.deadline, automatic.deadline + 90000);
  assert.equal(following.remaining, 80000);
  assert.equal(display().title, 'Reading');
  advance(4000);
  assert.deepEqual((await history()).active.items.map(item => item.actualMs), [55000, 4000]);
});

test('undoing automatic follow charges just the time it spent on the original item', async t => {
  const { command, advance, rehearsal, restart, history } = await weekend(t);
  await command('duration', { seconds: 75 });
  await command('start');
  advance(30000);
  await command('schedule', { timeId: rehearsal.planTimeId });
  advance(35000);
  // A display update checkpoints playback without replacing the undo command.
  const afterBoundary = await command('display');
  assert.equal(afterBoundary.index, 1);
  advance(5000);
  await restart();
  const restored = await command('undo');
  assert.equal(restored.index, 0);
  assert.equal(restored.remaining, 15000);
  assert.deepEqual((await history()).active.items.map(item => item.actualMs), [60000, 10000]);
});

test('undoing reset while in overtime preserves the overrun without charging stopped time', async t => {
  const { command, advance, display, history } = await weekend(t);
  await command('start');
  advance(61500);
  const reset = await command('reset');
  assert.equal(reset.remaining, 60000);
  assert.equal(reset.deadline, null);
  advance(8000);
  const resumed = await command('undo');
  assert.equal(resumed.remaining, -1500);
  advance(500);
  assert.equal(display().remaining, -2000);
  assert.equal((await history()).active.actualMs, 62000);
});
