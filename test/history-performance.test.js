'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const journal = require('../server/timer-history');
const { scheduled } = require('../server/timer');

function fixture() {
  const order = [
    { title: 'Opening', seconds: 30 },
    { title: 'Later service only', seconds: 75, excluded: ['am'] },
    { title: 'Note', seconds: 0 },
    { title: 'Reading', seconds: 60 },
    { title: 'Closing', seconds: 15 },
    { title: 'End note', seconds: 0 },
  ];
  return { id: 'sample', name: 'Sample', order, items: order, schedule: 'am',
    times: [{ id: 'am', startsAt: new Date(0).toISOString() }], planTimeId: 'am' };
}

test('checkpoints replace only changed items and leave earlier snapshots intact', () => {
  const state = fixture();
  const initial = journal.makeRun(state, -5000);
  const waiting = journal.accrue(initial, state, 0, scheduled);
  assert.equal(waiting.items, initial.items);
  assert.equal(waiting.startedAt, null);
  const first = journal.accrue(waiting, state, 29500, scheduled);
  assert.equal(first.startedAt, 0);
  assert.equal(first.items[0].actualMs, 29500);
  assert.equal(initial.items[0].actualMs, 0);
  const next = journal.accrue(first, state, 93000, scheduled);
  assert.deepEqual(next.items.map(item => item.actualMs), [30000, 0, 0, 60000, 3000, 0]);
  assert.equal(first.items[0].actualMs, 29500);
  assert.equal(first.items[3].actualMs, 0);
  assert.equal(next.items[1], first.items[1]);
  assert.equal(next.items[2], first.items[2]);
  const last = journal.accrue(next, state, 110000, scheduled);
  assert.equal(last.items[4].actualMs, 20000);
  assert.equal(last.items[3], next.items[3]);
  assert.equal(last.startedAt, 0);
});

test('manual reporting accounts for a pause and holds without altering an active run', () => {
  const state = fixture();
  const manual = { ...scheduled(state, 40000), schedule: null };
  const run = journal.makeRun(state, 40000);
  const active = journal.accrue(run, manual, 45000, scheduled);
  const paused = journal.accrue(active, { ...manual, deadline: null }, 47000, scheduled);
  const held = journal.accrue(paused, { ...manual, hold: {} }, 49000, scheduled);
  assert.equal(paused.items, active.items);
  assert.equal(held.items, paused.items);
  const resumed = journal.accrue(held, manual, 50000, scheduled);
  const report = journal.report(resumed, state, 50000);
  assert.deepEqual(report.items.map(item => item.plannedSeconds), [30, 0, 0, 60, 15, 0]);
  assert.equal(report.items[3].actualMs, 6000);
  assert.equal(report.actualMs, 6000);
  assert.equal(report.varianceMs, -99000);
  assert.equal(active.items[3].actualMs, 5000);
  assert.equal(resumed.items[1].plannedSeconds, 75);
  report.items[3].actualMs = 0;
  assert.equal(resumed.items[3].actualMs, 6000);
});

test('saved starts still match included items when there is no published time left', () => {
  const state = { ...fixture(), times: [], starts: [0, 30000, 30000, 90000, 105000] };
  const run = journal.makeRun(state, 24000);
  const measured = journal.accrue(run, state, 70000, scheduled);
  assert.deepEqual(measured.items.map(item => item.actualMs), [6000, 0, 0, 40000, 0, 0]);
});

test('summary folds each run once and appending retains an independent event window', () => {
  const history = [{ plannedSeconds: 20, actualMs: 15000 }, { plannedSeconds: 10, actualMs: 16000 }];
  assert.deepEqual(journal.summarize(history), { count: 2, plannedSeconds: 30, actualMs: 31000, varianceMs: 1000 });
  const events = Object.freeze(Array.from({ length: 250 }, (_, at) => ({ at })));
  const appended = journal.appendEvent(events, 'pause', null, 250, {});
  assert.equal(appended.length, 250);
  assert.equal(appended[0], events[1]);
  assert.equal(appended.at(-1).at, 250);
});
