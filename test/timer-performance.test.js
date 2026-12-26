'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

const start = Date.parse('2030-05-01T12:00:00Z');
function scheduledKiosk() {
  let now = start;
  const fixture = createKiosk({ now: () => now });
  const order = [
    { title: 'Intro', pre: true, seconds: 20 },
    { title: 'Announcement', seconds: 0 },
    { title: 'Morning', seconds: 15, excluded: ['b'] },
    { title: 'Afternoon', seconds: 30, excluded: ['a'] },
    { title: 'Note', seconds: 0 },
    { title: 'Another note', seconds: 0 },
    { title: 'Closing', seconds: 5 },
    { title: 'Last note', seconds: 0 },
  ];
  const times = [{ id: 'a', startsAt: new Date(start).toISOString() },
    { id: 'b', startsAt: new Date(start + 1000).toISOString() }];
  fixture.storage.set('host.timer.json', JSON.stringify({
    id: 'service', times, order, items: order, index: 0, schedule: 'a', planTimeId: 'a',
  }));
  return { ...fixture, at(offset) { now = start + offset; } };
}

test('display and timer track ties, overtime and backward clock jumps without a new revision', async () => {
  const f = scheduledKiosk();
  const kiosk = f.boot();
  const { revision } = (await kiosk.local('timer')).data;
  for (const [offset, index, title, end] of [
    [-20001, -1, 'Pre-service starts in', -20000],
    [-20000, 0, 'Intro', 0],
    [0, 2, 'Morning', 15000],
    [14999, 2, 'Morning', 15000],
    [15000, 5, 'Closing', 20000],
    [25000, 5, 'Closing', 20000],
    [-1, 0, 'Intro', 0],
    [1, 2, 'Morning', 15000],
  ]) {
    f.at(offset);
    const screen = kiosk.display();
    const { data } = await kiosk.local('timer');
    assert.equal(data.revision, revision);
    assert.equal(data.index, index);
    assert.equal(screen.title, title);
    assert.equal(screen.deadline, start + end);
    assert.equal(screen.remaining, end - offset);
    assert.equal(data.remaining, screen.remaining);
    assert.equal(data.variance.varianceMs, Math.max(0, offset - 20000));
    assert.equal(data.variance.expectedFinishAt, start + 20000);
  }
});

test('switching times at the same index, undo, hold and close discard stale projections', async () => {
  const f = scheduledKiosk();
  f.at(2000);
  const kiosk = f.boot();
  let timer = (await kiosk.local('timer')).data;
  async function command(action, fields = {}) {
    const response = await kiosk.local('timer', { revision: timer.revision, indexAtClick: timer.index, action, ...fields });
    assert.equal(response.status, 200);
    timer = response.data;
  }
  assert.equal(timer.index, 2);
  assert.equal(timer.variance.expectedFinishAt, start + 20000);
  await command('schedule', { timeId: 'b' });
  assert.equal(timer.index, 2);
  assert.equal(kiosk.display().title, 'Afternoon');
  assert.equal(timer.deadline, start + 31000);
  assert.equal(timer.variance.expectedFinishAt, start + 36000);
  assert.equal(f.boot().display().deadline, timer.deadline);
  await command('undo');
  assert.equal(kiosk.display().title, 'Morning');
  assert.equal(timer.variance.expectedFinishAt, start + 20000);
  await command('hold');
  const frozen = timer.remaining;
  f.at(3000);
  assert.equal((await kiosk.local('timer')).data.variance.predictedFinishAt, start + 20000);
  f.at(30000);
  assert.equal(kiosk.display().remaining, frozen);
  assert.equal((await kiosk.local('timer')).data.variance.predictedFinishAt, start + 30000 + 5000);
  await command('releaseHold');
  assert.equal((await kiosk.local('deselect', {})).status, 200);
  assert.equal(kiosk.display().active, false);
  assert.equal((await kiosk.local('timer')).data.variance, null);
});
