'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const { createKiosk } = require('./helpers/kiosk');

// One upcoming plan per service type. Delay just the plan requests so
// the real bundle handles overlapping commands and out-of-order replies.
function catalog(count, getPlans, now) {
  const calls = [];
  const kiosk = createKiosk({ config: { pco: { apiKey: 'synthetic' } }, now,
    async services({ pathname }) {
      calls.push(pathname);
      if (pathname.endsWith('/folders')) return [200, { data: [] }];
      if (pathname.endsWith('/service_types')) {
        return [200, { data: Array.from({ length: count }, (_, i) => ({
          id: String(i + 1), attributes: { name: 'Service ' + (i + 1) },
        })) }];
      }
      const id = pathname.split('/').at(-2);
      const status = await getPlans(id);
      return [status, { data: [{ id, attributes: { title: 'Plan ' + id } }] }];
    },
  }).boot();
  return { ...kiosk, calls };
}

test('large plan pickers share work while open and keep service order', async () => {
  const { local, calls } = catalog(100, async id => {
    await turn();
    if (id === '1') await turn();
    return 200;
  });
  const [plans, first, second] = await Promise.all([
    local('pco/plans'), local('pco/import', { planIds: ['99'] }), local('pco/import', { planIds: ['99', '100'] }),
  ]);
  assert.equal(plans.status, 200);
  assert.deepEqual(plans.data.groups[0].serviceTypes.map(type => type.name),
    Array.from({ length: 100 }, (_, i) => 'Service ' + (i + 1)));
  assert.equal(calls.length, 102);
  assert.equal(first.data.created.length + second.data.created.length, 2);
  assert.equal((await local('state')).data.services.length, 2);
  const next = await local('pco/plans');
  assert.equal(calls.length, 204, 'reopening the picker reads a fresh catalog');
  assert.equal(next.data.groups[0].serviceTypes[98].plans[0].existing, true);
});

test('a rate limit reaches every waiting operator and a retry starts fresh', async () => {
  let limited = true;
  const { local, calls } = catalog(60, async id => {
    if (limited && id === '1') return 429;
    await turn();
    return 200;
  });
  const results = await Promise.all([local('pco/import', { planIds: ['2'] }), local('pco/plans')]);
  assert.deepEqual(results.map(r => r.status), [429, 429]);
  assert.equal(calls.filter(path => path.endsWith('/service_types')).length, 1);
  assert.deepEqual((await local('state')).data.services, []);
  limited = false;
  assert.equal((await local('pco/import', { planIds: ['2'] })).data.created.length, 1);
});
