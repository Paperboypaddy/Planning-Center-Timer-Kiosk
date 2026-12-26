'use strict';

// Run from either checkout with node --expose-gc. All responses are synthetic.
const assert = require('node:assert/strict');
const path = require('node:path');
const pco = require(path.resolve('server/pco'));
const { mountPlanningCenter } = require(path.resolve('server/host-routes'));

const median = samples => samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };

// Sample between pages, outside response creation. Use distinct strings so
// the unused text in each source item takes real space on the JS heap.
async function measureOrder() {
  const saved = global.fetch;
  const retained = [];
  let start;
  global.fetch = async url => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    if (offset === 0) start = heap();
    if (offset === 4900) retained.push(heap() - start);
    const data = Array.from({ length: 100 }, (_, i) => ({
      id: String(offset + i), attributes: {
        title: 'Item ' + (offset + i), length: 60, sequence: 5000 - offset - i,
        description: 'A'.repeat(2048) + (offset + i),
      },
    }));
    const body = JSON.stringify({ data, meta: { next: offset < 4900 } });
    return { ok: true, status: 200, json: async () => JSON.parse(body) };
  };
  try {
    for (let i = 0; i < 6; i++) {
      const items = await pco.listItems('1', '1');
      assert.equal(items.length, 5000);
      assert.equal(items[0].title, 'Item 4999');
    }
    console.log('Heap growth after 49 pages (bytes):', median(retained.slice(1)));
  } finally { global.fetch = saved; }
}

// Isolate selecting 100 plans from an already loaded catalog and 2,000
// saved services. Includes duplicate checks and preparing the write.
async function measureSelection() {
  const original = pco.listPlanGroups;
  const groups = [{ serviceTypes: Array.from({ length: 100 }, (_, t) => ({
    plans: Array.from({ length: 200 }, (_, i) => ({
      id: String(200 * t + i), serviceTypeId: String(t), serviceTypeName: 'Type ' + t,
    })),
  })) }];
  const saved = Array.from({ length: 2000 }, (_, i) => ({ serviceId: String(i) }));
  const planIds = Array.from({ length: 100 }, (_, i) => String(19999 - i));
  let select;
  mountPlanningCenter({
    get() {}, delete() {}, post(route, fn) { if (route === '/api/pco/import') select = fn; },
  }, {
    services: { list: () => saved, save() {} },
    setup: { connectionVersion: () => 0 },
    credential: async () => 'fixture', signal() {}, newId: () => 'test',
  });
  pco.listPlanGroups = async () => groups;
  try {
    const times = [];
    const res = { set() {}, json(data) { assert.equal(data.created.length, 100); } };
    for (let i = 0; i < 12; i++) {
      const start = performance.now();
      await select({ body: { planIds } }, res);
      if (i >= 3) times.push(performance.now() - start);
    }
    console.log('Select 100 of 20,000 plans (ms):', median(times).toFixed(2));
  } finally { pco.listPlanGroups = original; }
}

async function main() {
  if (!global.gc) throw new Error('Use node --expose-gc tools/bench-import.js');
  console.log(process.version, process.platform, process.arch);
  await measureOrder();
  await measureSelection();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
