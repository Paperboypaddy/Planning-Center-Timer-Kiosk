'use strict';

// Measure only the journal work. Prepare the clock once and exclude disk I/O,
// HTTP and JSON serialization. Run this same script from each checkout root.
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const { scheduled } = require(path.resolve('server/timer'));
const journal = require(path.resolve('server/timer-history'));

function measure(label, iterations, operation) {
  const samples = [];
  let result;
  for (let round = 0; round < 10; round++) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) result = operation();
    if (round > 0) samples.push((performance.now() - start) * 1000 / iterations);
  }
  console.log(label, samples.sort((a, b) => a - b)[4].toFixed(3), 'µs/op (median)');
  return result;
}

console.log(process.version, process.platform, process.arch);
const start = Date.parse('2030-01-01T00:00:00Z');
for (const count of [30, 500]) {
  const order = Array.from({ length: count }, (_, i) => ({
    title: 'Item ' + i, seconds: i % 7 === 6 ? 0 : 60, excluded: i % 5 === 4 ? ['am'] : [],
  }));
  const state = { id: 'sample', name: 'Sample', order, items: order, planTimeId: 'am',
    times: [{ id: 'am', startsAt: new Date(start).toISOString() }], schedule: 'am' };
  const now = start + 75000;
  const view = scheduled(state, now);
  const clock = () => view;
  const manual = { ...view, schedule: null };
  const run = journal.makeRun(state, now - 1000);
  const iterations = count === 30 ? 10000 : 1000;
  console.log(count, 'items');
  const checkpoint = measure('Manual checkpoint', iterations, () => journal.accrue(run, manual, now, clock));
  console.log('  New item objects:', checkpoint.items.filter((item, i) => item !== run.items[i]).length);
  const automatic = () => journal.accrue(run, state, now, clock);
  measure('Automatic checkpoint', iterations, automatic);
  measure('Active history report including automatic checkpoint', iterations,
    () => journal.report(automatic(), state, now));
}
