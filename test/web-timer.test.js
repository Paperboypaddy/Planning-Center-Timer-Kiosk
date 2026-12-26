'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

let timerView, timeChoices, formatDuration, parseDuration, validCue;
before(async () => {
  ({ timerView, timeChoices, formatDuration, parseDuration, validCue } = await import('../web/timer.mjs'));
});

const now = Date.parse('2030-01-01T00:00:00Z');
const items = [{ title: 'Welcome', seconds: 90 }, { title: 'Note', seconds: 0 }, { title: 'Talk', seconds: 900 }];
const plan = {
  index: 0, items, account: { role: 'operator' }, now, deadline: null, remaining: 90000,
  times: [{ id: 'morning', startsAt: new Date(now).toISOString(), timeType: 'service' }],
  capabilities: { timingModes: 1 }, canSchedule: true,
};

test('web clock follows the kiosk deadline, with spoken units and text at warning and overtime boundaries', () => {
  const timer = { ...plan, deadline: now + 3661000 };
  const initial = timerView(timer, -10);
  assert.equal(initial.clock, '1:01:01');
  assert.equal(initial.spoken, '1 hour, 1 minute, 1 second remaining');
  assert.equal(initial.tone, 'normal');
  assert.equal(initial.can.start, false);
  assert.equal(initial.can.pause, true);

  assert.equal(timerView(timer, 3600999).clock, '01:01');
  const low = timerView(timer, 3601000);
  assert.equal(low.clock, '01:00');
  assert.equal(low.status, 'Running · Time low');
  assert.equal(low.tone, 'warning');
  assert.equal(timerView(timer, 3661000).spoken, '0 seconds remaining');
  // The console shows only completed seconds of overtime.
  assert.equal(timerView(timer, 3661001).status, 'Running · Overtime');
  assert.equal(timerView(timer, 3661999).clock, '00:00');
  const late = timerView(timer, 3663000);
  assert.equal(late.clock, '+00:02');
  assert.equal(late.spoken, '2 seconds overtime');
  assert.equal(late.tone, 'danger');
  assert.equal(late.title, 'Welcome');

  assert.equal(timerView(plan, 1000000).clock, '01:30');
  assert.equal(timerView({ ...plan, remaining: -1200 }, 1000000).status, 'Paused · Overtime');
});

test('single controller gates playback, preserves emergency hold and distinguishes identical names', () => {
  const account = { role: 'operator', username: 'Pat' };
  const control = { enabled: true, revision: 'v1', holder: null, mine: false };
  const idle = timerView({ account, control });
  assert.equal(idle.can.load, false);
  assert.equal(idle.handoff, 'take');
  const other = { ...plan, account, control: { ...control, holder: 'Pat' } };
  const view = timerView(other);
  assert.equal(view.handoff, null);
  assert.deepEqual(Object.keys(view.can).filter(key => view.can[key]), ['hold']);
  assert.equal(timerView({ ...other, hold: {} }).can.releaseHold, false);
  assert.equal(timerView({ ...other, account: { role: 'admin' } }).handoff, 'release');
  const mine = timerView({ ...plan, control: { ...control, holder: 'Pat', mine: true } });
  assert.equal(mine.handoff, 'release');
  assert.equal(mine.can.start, true);
  const viewer = timerView({ ...plan, control, account: { role: 'viewer' } });
  assert.equal(viewer.handoff, null);
  assert.equal(viewer.can.hold, false);
});

test('web commands depend on role, loaded service and available schedule', () => {
  for (const account of [{ role: 'viewer' }, undefined]) {
    const view = timerView({ ...plan, account, canUndo: true });
    assert.equal(view.position, 'Item 1 of 3');
    assert.equal(Object.values(view.can).some(Boolean), false);
  }
  const idle = timerView({ account: { role: 'admin' } });
  assert.equal(idle.active, false);
  assert.deepEqual(Object.keys(idle.can).filter(key => idle.can[key]), ['load']);

  const paused = timerView(plan);
  assert.equal(paused.next, 'Note');
  assert.equal(paused.mode, 'Full item length');
  assert.equal(paused.can.previous, false);
  assert.equal(paused.can.duration, true);
  assert.equal(paused.can.schedule, true);
  assert.equal(timerView({ ...plan, showNext: false }).next, '');
  assert.equal(timerView({ ...plan, index: 2 }).can.next, false);
  assert.equal(timerView({ ...plan, items: [items[1]] }).can.schedule, false);
  const invalid = { ...plan, times: [{ id: 'bad', startsAt: 'broken' }] };
  assert.equal(timerView(invalid).can.schedule, false);
  assert.deepEqual(timeChoices(invalid), []);
  assert.equal(timeChoices(plan)[0].id, 'morning');
  assert.match(timeChoices(plan)[0].label, /service/);
});

test('web remote follows synthetic kiosk snapshots across schedule, manual takeover, hold, cue and undo', async () => {
  let time = now - 30000;
  const kiosk = createKiosk({ now: () => time });
  kiosk.storage.set('host.timer.json', JSON.stringify({ ...plan, order: items, id: 'test', name: 'Morning' }));
  const { local } = kiosk.boot();
  let timer = (await local('timer')).data;
  async function command(action, args) {
    assert.equal(timerView(timer).can[action], true, action);
    const result = await local('timer', { action, ...args, revision: timer.revision, indexAtClick: timer.index });
    assert.equal(result.status, 200, action);
    timer = result.data;
    return timerView(timer);
  }

  const early = await command('schedule', { timeId: 'morning' });
  assert.equal(early.title, 'Service starts in');
  assert.equal(early.next, 'Welcome');
  assert.equal(early.position, '');
  assert.equal(early.can.reset, false);
  assert.equal(early.clock, '00:30');
  time = now;
  timer = (await local('timer')).data;
  const running = timerView(timer);
  assert.equal(running.mode, 'Automatic schedule');
  assert.equal(running.nextIndex, 2);
  assert.equal(running.next, 'Talk');
  const paused = await command('pause');
  assert.equal(paused.mode, 'End item on time');
  assert.equal(paused.can.adjust, false);
  assert.equal(paused.can.duration, false);
  assert.equal(paused.next, 'Note');
  assert.equal((await command('undo')).mode, 'Automatic schedule');

  const held = await command('hold');
  assert.equal(held.status, 'Emergency hold · Stand by');
  assert.equal(held.tone, 'danger');
  assert.deepEqual(Object.keys(held.can).filter(key => held.can[key]).sort(), ['cue', 'releaseHold', 'settings']);
  const cued = await command('cue', { text: 'Please wait' });
  assert.equal(cued.cue, 'Please wait');
  await command('clearCue');
  assert.equal((await command('releaseHold')).can.start, true);
  assert.equal((await command('timingMode', { mode: 'duration' })).can.adjust, true);
});

test('web exact duration and cue fields respect timer command limits', () => {
  for (const seconds of [0, 1, 59, 60, 901, 3600, 86399, 86400]) {
    assert.equal(parseDuration(formatDuration(seconds)), seconds);
  }
  assert.equal(parseDuration(' 1:05 '), 65);
  assert.equal(parseDuration('120'), 120);
  assert.equal(parseDuration('90:00'), 5400);
  for (const input of ['', '1:60', '1:5', '1:60:00', '24:00:01', '86401', '-1', '2.5', '1e2', '1::10']) {
    assert.equal(parseDuration(input), null, input);
  }
  assert.equal(validCue('   '), false);
  assert.equal(validCue(' ' + '🎶'.repeat(180) + ' '), true);
  assert.equal(validCue('🎶'.repeat(181)), false);
});

test('the remote presents the kiosk forecast and the most recent shared action', async () => {
  const { serviceDetails } = await import('../web/timer.mjs');
  assert.deepEqual(serviceDetails({ now }), { last: '', finish: '' });
  const lastAction = { actor: { username: 'Sound desk' }, action: 'pause', at: now };
  const variance = { predictedFinishAt: now + 30000, varianceMs: 1500 };
  const { last, finish } = serviceDetails({ now, lastAction, variance });
  assert.match(last, /^Paused timer · Sound desk · /);
  assert.match(finish, /00:02 behind$/);
  variance.varianceMs = -61000;
  assert.match(serviceDetails({ now, variance }).finish, /01:01 ahead$/);
  variance.varianceMs = -49;
  assert.match(serviceDetails({ now, variance }).finish, /On schedule$/);
  variance.predictedFinishAt = 1e21;
  assert.equal(serviceDetails({ now, variance }).finish, '');
});
