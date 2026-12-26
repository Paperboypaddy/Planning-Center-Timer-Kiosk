'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduled, variance } = require('../server/timer');

const start = Date.parse('2030-01-01T10:00:00Z');
const order = [
  { title: 'Doors', pre: true, seconds: 30 },
  { title: 'Welcome', seconds: 10 },
  { title: 'Announcements', seconds: 20, excluded: ['early'] },
  { title: 'Song', seconds: 50 },
  { title: 'Dismissal', post: true, seconds: 60 },
  { title: 'Walk out', post: true, seconds: 30 },
];
const plan = { order, times: [{ id: 'early', startsAt: new Date(start).toISOString() }] };

test('following the clock finishes on time even as post-service items run into overtime', () => {
  // Older saved schedules may not have a separate planTimeId.
  const state = { ...plan, schedule: 'early' };
  for (const [seconds, index] of [[-31, -1], [-30, 0], [0, 1], [10, 2], [60, 3], [119, 3], [120, 4], [180, 4]]) {
    const now = start + seconds * 1000;
    assert.equal(scheduled(state, now).index, index);
    assert.deepEqual(variance(state, now), {
      timeId: 'early', expectedStartAt: start, expectedFinishAt: start + 60000,
      predictedFinishAt: start + 60000, varianceMs: 0, estimated: false, paused: false,
    }, 'at ' + seconds + ' seconds');
  }
});

test('with no post-service item, overtime on the final timed item still pushes the finish back', () => {
  const state = { ...plan, order: order.slice(0, 4), schedule: 'early' };
  assert.equal(variance(state, start + 59500).varianceMs, 0);
  assert.equal(variance(state, start + 65500).varianceMs, 5500);
});

test('manual estimates count time remaining, future service items and pauses, excluding walk out', () => {
  const state = { ...plan, planTimeId: 'early', items: order.filter(item => !item.excluded),
    index: 1, deadline: start + 5000 };
  assert.equal(variance(state, start + 3000).varianceMs, -5000);
  assert.equal(variance(state, start + 20000).varianceMs, 10000);
  const paused = { ...state, deadline: null, remaining: 2000 };
  assert.deepEqual(variance(paused, start + 20000), {
    timeId: 'early', expectedStartAt: start, expectedFinishAt: start + 60000,
    predictedFinishAt: start + 72000, varianceMs: 12000, estimated: true, paused: true,
  });
  assert.equal(variance({ ...state, times: [] }, start), null);
  assert.equal(variance({ ...state, times: [{ id: 'early', startsAt: 'invalid' }] }, start), null);
});
