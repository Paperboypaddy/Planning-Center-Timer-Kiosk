'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduled } = require('../server/timer');
const journal = require('../server/timer-history');

const start = Date.parse('2032-03-14T01:59:59-05:00');
const times = [{ id: 'first', startsAt: new Date(start).toISOString() },
  { id: 'second', startsAt: new Date(start + 60_000).toISOString() }];

test('a late checkpoint credits the final two timed items of a filtered 10,000-row service', () => {
  const order = Array.from({ length: 10_000 }, (_, i) => ({
    title: String(i), seconds: i % 2 ? 0 : 1,
    excluded: i === 0 ? ['second'] : undefined,
  }));
  // A saved automatic timer can still have all the slots from the initial
  // manual load. Its active schedule excludes the first timed item.
  const state = { times, items: order, order, itemSlots: order.map((_, i) => i),
    schedule: 'second', planTimeId: 'second' };
  const now = start + 60_000 + 4_999_500;
  const initial = journal.makeRun(state, now - 2_500);
  const view = scheduled(state, now);
  assert.equal(view.items[view.index].title, '9998');
  const checkpoint = journal.accrue(initial, state, now, scheduled);
  assert.equal(checkpoint.items[9_996].actualMs, 1000);
  assert.equal(checkpoint.items[9_998].actualMs, 1500);
  assert.equal(checkpoint.items[9_997].actualMs, 0);
  assert.equal(checkpoint.startedAt, now - 2500);
  assert.equal(initial.items[9_996].actualMs, 0);
  assert.equal(journal.report(checkpoint, state, now).plannedSeconds, 4999);
});

test('history splits automatic playback over exclusions, notes and final overtime without mutating the prior run', () => {
  const order = [
    { title: 'Opening', seconds: 30, pre: true },
    { title: 'Reading', seconds: 20, excluded: ['first'] },
    ...Array.from({ length: 9_996 }, () => ({ title: 'Note', seconds: 0 })),
    { title: 'Closing', seconds: 5 },
    { title: 'Notes', seconds: 0 },
  ];
  const state = { times, items: order, order, schedule: 'first', planTimeId: 'first' };
  const initial = journal.makeRun(state, start - 40_000);
  const boundary = journal.accrue(initial, state, start, scheduled);
  const late = journal.accrue(boundary, state, start + 7_000, scheduled);
  const report = journal.report(late, state, start + 7_000);
  assert.equal(initial.startedAt, null);
  assert.equal(initial.items[0].actualMs, 0);
  assert.equal(boundary.items[9_998].actualMs, 0);
  assert.equal(report.startedAt, start - 30_000);
  assert.equal(report.actualMs, 37_000);
  assert.equal(report.varianceMs, 2_000);
  assert.equal(report.items[0].actualMs, 30_000);
  assert.equal(report.items[9_998].actualMs, 7_000);
  const manual = { ...state, schedule: null, itemSlots: order.map((_, i) => i) };
  assert.equal(journal.report(initial, manual, start).plannedSeconds, 55);
});
