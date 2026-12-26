'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { transition, scheduled } = require('../server/timer');
const { due, nextCue } = require('../server/cues');

const order = [
  { id: '10', seconds: 10, pre: true },
  { id: '11', seconds: 5, excluded: ['early'] },
  { id: '12', seconds: 0 },
  { id: '13', seconds: 3 },
  { id: '14', seconds: 2 },
  { id: '15', seconds: 0 }
];
const loaded = {
  run: { id: 'test-run' }, order, items: order, index: 0, remaining: 10000,
  itemElapsedMs: 0, now: 0, deadline: null,
  times: [{ id: 'early', startsAt: new Date(10000).toISOString() }]
};
function command(state, action, now, fields) {
  const change = transition(state, { action, ...fields }, now);
  assert.ok(change);
  return { ...state, ...change, now };
}
const running = command(loaded, 'start', 0);
const following = command(loaded, 'schedule', -1000, { timeId: 'early' });
function clock(now) {
  return { ...scheduled(following, now), now };
}
const start = { id: 'a', itemId: '10', when: 'start' };
const five = { id: 'b', itemId: '10', when: 'remaining', seconds: 5 };
const over = { id: 'c', itemId: '10', when: 'overtime' };
const hold = { id: 'd', itemId: '10', when: 'hold' };
const release = { id: 'e', itemId: '10', when: 'release' };
const cues = [start, five, over, hold, release];

test('manual start fires at playback, never on selection, repeated reads or resume', () => {
  const full = { ...five, seconds: 10 };
  const rules = [...cues, full, { ...five, seconds: 11 }];
  assert.deepEqual(due(null, running, rules), []);
  assert.deepEqual(due(loaded, loaded, rules, 'load'), []);
  assert.deepEqual(due(loaded, running, rules, 'start'), [
    { cue: start, at: 0, missed: false },
    { cue: full, at: 0, missed: false }
  ]);
  assert.deepEqual(due(running, running, rules), []);
  const paused = command(running, 'pause', 4000);
  const resumed = command(paused, 'start', 20000);
  assert.deepEqual(due(paused, { ...paused, now: 20000 }, rules), []);
  assert.deepEqual(due(paused, resumed, rules, 'start'), []);
  assert.deepEqual(due(resumed, { ...resumed, now: 21000 }, rules),
    [{ cue: five, at: 21000, missed: false }]);
});

test('manual crossings preserve their original deadline and drop only beyond two seconds', () => {
  const tick = now => ({ ...running, now });
  assert.deepEqual(due(tick(4999), tick(7000), cues), [{ cue: five, at: 5000, missed: false }]);
  assert.deepEqual(due(tick(4999), tick(7001), cues), [{ cue: five, at: 5000, missed: true }]);
  assert.deepEqual(due(tick(5000), tick(9999), cues), []);
  assert.deepEqual(due(tick(9999), tick(10000), cues), [{ cue: over, at: 10000, missed: false }]);
  assert.deepEqual(due(tick(11000), tick(10000), cues), []);
  assert.deepEqual(due(tick(0), { ...tick(10000), run: { id: 'replacement' } }, cues), []);
  assert.deepEqual(due(tick(0), {}, cues, 'deselect'), []);
});

test('running jumps start only a forward destination, never a skipped or restored item', () => {
  const target = { ...start, itemId: '13' };
  const rules = [...cues, { ...start, itemId: '11' }, target];
  const forward = command(running, 'jump', 200, { index: 3 });
  const back = command(forward, 'jump', 500, { index: 0 });
  assert.deepEqual(due(running, forward, rules, 'jump'), [{ cue: target, at: 200, missed: false }]);
  assert.deepEqual(due(forward, back, rules, 'jump'), []);
  assert.deepEqual(due(back, forward, rules, 'undo'), []);
  assert.deepEqual(due(loaded, command(loaded, 'jump', 0, { index: 3 }), rules, 'jump'), []);
  assert.deepEqual(due(loaded, { ...running, items: [{ title: 'Legacy', seconds: 10 }] }, rules, 'start'), []);
});

test('a running edit crosses a threshold when applied, extending or editing while paused does not', () => {
  const shorter = command(running, 'adjust', 100, { seconds: -8 });
  assert.deepEqual(due(running, shorter, cues, 'adjust'), [{ cue: five, at: 100, missed: false }]);
  assert.deepEqual(due(shorter, command(shorter, 'adjust', 100, { seconds: 8 }), cues, 'adjust'), []);
  assert.deepEqual(due(shorter, command(shorter, 'duration', 300, { seconds: 0 }), cues, 'duration'),
    [{ cue: over, at: 300, missed: false }]);
  assert.deepEqual(due(loaded, command(loaded, 'duration', 300, { seconds: 0 }), cues, 'duration'), []);
  assert.deepEqual(due(running, command(running, 'duration', 0, { seconds: 0 }), [over, five], 'duration'),
    [{ cue: five, at: 0, missed: false }, { cue: over, at: 0, missed: false }]);
});

test('selecting a time that excludes the current item does not cross cues for its replacement', () => {
  const before = command(running, 'jump', 4000, { index: 1 });
  const after = command(before, 'timingMode', 4000, { mode: 'schedule', timeId: 'early' });
  assert.equal(after.items[after.index].id, '12');
  assert.deepEqual(due(before, after, [{ ...five, itemId: '12' }], 'timingMode'), []);
});

test('only matching hold or release cues fire while the countdown is suspended', () => {
  const held = { ...running, hold: { at: 5000 }, now: 5000, deadline: null, remaining: 5000 };
  const released = { ...held, hold: null, now: 12000 };
  assert.deepEqual(due(running, held, [...cues, { ...hold, itemId: '11' }], 'hold'),
    [{ cue: hold, at: 5000, missed: false }]);
  assert.deepEqual(due(held, held, cues, 'hold'), []);
  assert.deepEqual(due(held, { ...held, now: 12000 }, cues), []);
  assert.deepEqual(due(held, released, cues, 'releaseHold'), [{ cue: release, at: 12000, missed: false }]);
  assert.deepEqual(due(released, released, cues, 'releaseHold'), []);
  assert.equal(nextCue(held, cues), null);
});

test('automatic playback includes skipped timed items in order, excluding notes and omitted items', () => {
  const service = { ...start, itemId: '13' };
  const warning = { ...five, itemId: '13', seconds: 1 };
  const last = { ...start, itemId: '14' };
  const end = { ...over, itemId: '14' };
  const rules = [
    end, last, warning, service, ...cues,
    { ...start, itemId: '11' }, { ...start, itemId: '12' }, { ...start, itemId: '15' },
    { ...five, itemId: '13' }, { ...over, itemId: '13' }
  ];
  assert.deepEqual(due(clock(-1), clock(15000), rules), [
    { cue: start, at: 0, missed: true },
    { cue: five, at: 5000, missed: true },
    { cue: service, at: 10000, missed: true },
    { cue: warning, at: 12000, missed: true },
    { cue: last, at: 13000, missed: false },
    { cue: end, at: 15000, missed: false }
  ]);
  assert.deepEqual(due(clock(15000), clock(16000), rules), []);
  assert.deepEqual(due(clock(9999), clock(10000), rules), [{ cue: service, at: 10000, missed: false }]);
  assert.deepEqual(due(clock(13000), clock(11000), rules), []);
  assert.deepEqual(due(clock(-1), clock(15000), rules, 'undo'), []);
});

test('joining the clock considers only the active slot and keeps its original start', () => {
  const target = { ...start, itemId: '13' };
  const rules = [...cues, target];
  assert.deepEqual(due(loaded, clock(-1), rules, 'schedule'), []);
  assert.deepEqual(due(loaded, clock(10999), rules, 'schedule'), [{ cue: target, at: 10000, missed: false }]);
  assert.deepEqual(due(loaded, clock(12001), rules, 'schedule'), [{ cue: target, at: 10000, missed: true }]);
  assert.deepEqual(due(clock(10999), clock(11000), rules, 'schedule'), []);
});

test('next cue uses the current deadline in manual mode and future timed slots in automatic mode', () => {
  const target = { ...start, itemId: '13' };
  const rules = [target, ...cues];
  assert.equal(nextCue(null, rules), null);
  assert.equal(nextCue(loaded, rules), null);
  assert.deepEqual(nextCue(running, rules), { cue: five, at: 5000 });
  assert.deepEqual(nextCue({ ...running, now: 5000 }, rules), { cue: over, at: 10000 });
  assert.equal(nextCue({ ...running, now: 10000 }, rules), null);
  assert.deepEqual(nextCue(clock(-1), rules), { cue: start, at: 0 });
  assert.deepEqual(nextCue(clock(5001), rules), { cue: target, at: 10000 });
  assert.equal(nextCue(clock(10000), rules), null);
});
