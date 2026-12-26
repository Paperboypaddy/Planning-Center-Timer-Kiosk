'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

const start = Date.parse('2030-03-10T09:59:30Z');
const items = [{ title: 'Welcome', seconds: 60 }, { title: 'Talk', seconds: 120 }];
const remaining = view => view.deadline == null ? view.remaining : view.deadline - view.now;

function rehearsal(headless = false) {
  let wall = start, ticks = 40000;
  const fixture = createKiosk({ device: { headless }, now: () => wall, elapsedMs: () => ticks });
  fixture.storage.set('host.timer.json', JSON.stringify({
    id: 'morning', name: 'Morning', revision: 'loaded', index: 0,
    items, order: items, itemSlots: [0, 1], remaining: 60000, deadline: null,
    planTimeId: 'early', times: [{ id: 'early', startsAt: new Date(start).toISOString() }],
    timingMode: 'duration', itemElapsedMs: 0, itemRunStartedAt: null,
  }));
  let host = fixture.boot();
  const read = async (path = 'timer') => (await host.local(path)).data;
  let revision = 'loaded';
  return {
    fixture, read, tick: () => host.tick(), display: () => host.display([]),
    advance(ms, correction = 0) { ticks += ms; wall += ms + correction; },
    reboot() { ticks = 0; host = fixture.boot(); },
    async command(action, options = {}) {
      const result = await host.local('timer', { revision, action, ...options });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      revision = result.data.revision;
      return result.data;
    },
  };
}

test('a running duration survives corrections in both directions and restart without a new revision', async () => {
  const r = rehearsal();
  await r.command('start');
  r.advance(5000);
  const adjusted = await r.command('adjust', { seconds: 15 });
  const events = await r.read('timer/events');
  r.advance(7000, 3600000);
  const screen = r.display();
  assert.equal(screen.now, start + 3612000);
  assert.equal(remaining(screen), 63000);
  assert.equal(screen.offline, true);
  assert.equal((await r.read()).deadline, screen.deadline);
  assert.equal((await r.read()).revision, adjusted.revision);
  assert.deepEqual(await r.read('timer/events'), events);
  assert.equal((await r.read('timer/history')).active.actualMs, 12000);

  r.advance(1000, -7200000);
  assert.equal((await r.read('timer/history')).active.actualMs, 13000);
  r.advance(3000);
  r.reboot();
  assert.equal(remaining(r.display()), 59000);
  const paused = await r.command('pause');
  assert.equal(paused.remaining, 59000);
  assert.equal(paused.itemElapsedMs, 16000);
  assert.equal((await r.read('timer/history')).active.actualMs, 16000);
});

test('sleep without polls counts through overtime without rewriting the file', async () => {
  const r = rehearsal();
  await r.command('start');
  const saved = r.fixture.timerFile();
  r.advance(126000);
  assert.equal(remaining(r.display()), -66000);
  assert.equal(r.fixture.timerFile(), saved);
  r.advance(1000, -3600000);
  assert.equal(remaining(await r.command('hold')), -67000);
  r.advance(3600000, 7200000);
  assert.equal(remaining(r.display()), -67000);
  r.reboot();
  assert.equal(r.display().hold, true);
  assert.equal((await r.command('releaseHold')).deadline, null);
  assert.equal((await r.read('timer/history')).active.actualMs, 127000);
});

test('published deadlines follow UTC, while switching back uses actual time spent running', async () => {
  const r = rehearsal();
  await r.command('timingMode', { mode: 'schedule', timeId: 'early' });
  await r.command('start');
  r.advance(10000, 90000);
  assert.equal(r.display().title, 'Welcome');
  assert.equal(remaining(r.display()), -40000);
  assert.equal(remaining(await r.command('timingMode', { mode: 'duration' })), 50000);
  assert.equal((await r.read('timer/history')).active.actualMs, 10000);

  await r.command('schedule', { timeId: 'early' });
  assert.equal(r.display().title, 'Talk');
  r.advance(2000, -60000);
  assert.equal(r.display().title, 'Welcome');
  assert.equal(remaining(r.display()), 18000);
  r.advance(80000);
  assert.equal(r.display().title, 'Talk');
  assert.equal(remaining(r.display()), 58000);
});

test('paused time is frozen while a prior running deadline stays usable for undo', async () => {
  const r = rehearsal();
  await r.command('start');
  r.advance(2000);
  await r.command('pause');
  r.advance(0, 86400000);
  assert.equal(remaining(r.display()), 58000);
  r.reboot();
  const undo = await r.command('undo');
  assert.equal(remaining(undo), 58000);
  assert.equal(undo.deadline, start + 86460000);
});

test('a restart with a clock earlier than the last command cannot add hours to an item', async () => {
  const r = rehearsal();
  await r.command('start');
  r.advance(11000);
  await r.command('cue', { text: 'Ready' });
  r.advance(0, -3600000);
  r.reboot();
  assert.equal(remaining(r.display()), 49000);
  r.advance(1000);
  r.reboot();
  assert.equal(remaining(r.display()), 48000);
  assert.equal((await r.command('pause')).itemElapsedMs, 12000);
  assert.equal((await r.read('timer/history')).active.actualMs, 12000);
});

test('a missed correction save retries without interrupting the screen or flooding storage', async t => {
  const r = rehearsal();
  await r.command('start');
  const saved = r.fixture.timerFile();
  const write = r.fixture.storage.set.bind(r.fixture.storage);
  let attempts = 0;
  t.mock.method(r.fixture.storage, 'set', (name, value) => {
    if (name === 'host.timer.json.tmp' && ++attempts === 1) throw new Error('Unavailable');
    return write(name, value);
  });
  r.advance(4000, 3600000);
  assert.equal(remaining(r.display()), 56000);
  r.advance(4999);
  assert.equal(remaining(await r.read()), 51001);
  assert.equal(r.fixture.timerFile(), saved);
  assert.equal(attempts, 1);
  r.advance(1);
  assert.equal(remaining(r.display()), 51000);
  assert.equal(attempts, 2);
  r.reboot();
  assert.equal(remaining(r.display()), 51000);
});

test('a headless kiosk saves a correction before any screen reconnects', async () => {
  const r = rehearsal(true);
  const started = await r.command('start');
  assert.equal(started.connected, false);
  r.advance(5000, 7200000);
  await r.tick();
  r.advance(20000);
  r.reboot();
  const current = await r.read();
  assert.equal(remaining(current), 35000);
  assert.equal(current.revision, started.revision);
  assert.equal((await r.read('timer/history')).active.actualMs, 25000);
});

test('a backward correction to a paused timer applies to undo only once', async () => {
  const r = rehearsal();
  await r.command('start');
  r.advance(2000);
  await r.command('pause');
  r.advance(0, -3600000);
  r.display();
  r.reboot();
  assert.equal(remaining(await r.command('undo')), 58000);
});

test('the first correction after a restart with a slow clock counts the whole time away', async () => {
  for (const behind of [15000, 3600000]) {
    const r = rehearsal();
    await r.command('start');
    r.advance(5000);
    r.advance(20000, -behind);
    r.reboot();
    r.display();
    r.advance(2000, behind);
    assert.equal(remaining(r.display()), 33000);
    // Later corrections must not count any of that time again.
    r.advance(1000, 3600000);
    assert.equal(remaining(r.display()), 32000);
    r.reboot();
    assert.equal(remaining(r.display()), 32000);
    assert.equal((await r.read('timer/history')).active.actualMs, 28000);
  }
});

test('a change to the timer after a restart ends the wait for the first correction', async () => {
  const r = rehearsal();
  await r.command('start');
  r.advance(5000, -3600000);
  r.reboot();
  await r.command('duration', { seconds: 40 });
  r.advance(1000, 3600000);
  assert.equal(remaining(r.display()), 39000);
});

test('a correction while following the published times is not counted as time played', async () => {
  for (const correction of [15000, -15000]) {
    const r = rehearsal();
    await r.command('start');
    r.advance(5000);
    await r.command('schedule', { timeId: 'early' });
    r.advance(16000, correction);
    assert.equal(r.display().title, 'Welcome');
    const { index } = await r.read();
    assert.equal(remaining(await r.command('timingMode', { mode: 'duration', indexAtClick: index })), 39000);
  }
});
