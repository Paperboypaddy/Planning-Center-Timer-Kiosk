'use strict';

// Run from the checkout under test. Measure just the mounted JS timer, with
// a separate pass including serialization of the response sent to a remote.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PerformanceObserver } = require('node:perf_hooks');
const { setImmediate } = require('node:timers/promises');
const mountTimer = require(path.resolve('server/timer'));

const start = Date.parse('2030-01-01T00:00:00Z');
const iterations = 3000;
let now;
function fixture(dir, size, automatic) {
  const order = Array.from({ length: size }, (_, i) => ({
    title: 'Item ' + i, seconds: i % 7 === 0 ? 0 : 30, pre: i < 2, post: i >= size - 2,
    excluded: i % 9 === 0 ? ['main'] : [],
  }));
  const state = { order, items: order, times: [{ id: 'main', startsAt: new Date(start).toISOString() }],
    index: 1, deadline: start, planTimeId: 'main', showNext: true, schedule: automatic ? 'main' : null };
  const configPath = path.join(dir, 'host');
  fs.writeFileSync(configPath + '.timer.json', JSON.stringify(state));
  let get, response;
  const timer = mountTimer({
    get(route, handler) { if (route === '/api/timer') get = handler; }, post() {},
  }, { configPath, connected: () => true });
  const res = { set() { return this; }, json(value) { response = value; } };
  const poll = () => { get({}, res); return response; };
  return { display: timer.displaySnapshot, poll, json: () => JSON.stringify(poll()) };
}

async function measure(name, read) {
  function run() {
    let checksum = 0;
    for (let i = 0; i < iterations; i++) {
      now = start + 250 * i;
      const result = read();
      checksum += typeof result === 'string' ? result.length : result.deadline - now;
    }
    return checksum;
  }
  run();
  const times = [];
  let collections = 0, checksum = 0;
  const observer = new PerformanceObserver(list => { collections += list.getEntries().length; });
  observer.observe({ entryTypes: ['gc'] });
  for (let i = 0; i < 5; i++) {
    const before = performance.now();
    checksum += run();
    times.push(performance.now() - before);
  }
  await setImmediate();
  collections += observer.takeRecords().length;
  observer.disconnect();
  const ms = times.sort((a, b) => a - b)[2];
  console.log(name, { medianMs: +ms.toFixed(2), collections, checksum });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-bench-'));
  const realNow = Date.now;
  try {
    Date.now = () => now;
    console.log(process.version, '5 batches of', iterations, 'reads, GC count across all batches');
    for (const size of [64, 512]) {
      now = start;
      const auto = fixture(dir, size, true);
      await measure(size + ' automatic display', auto.display);
      await measure(size + ' automatic poll', auto.poll);
      await measure(size + ' automatic poll + JSON', auto.json);
      await measure(size + ' manual poll', fixture(dir, size, false).poll);
    }
  } finally {
    Date.now = realNow;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
