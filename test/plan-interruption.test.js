'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const { createKiosk } = require('./helpers/kiosk');

async function connect(local) {
  const { data } = await local('pco/oauth/start', {});
  const state = new URL(data.url).searchParams.get('state');
  assert.equal((await local('pco/oauth/finish', { state, code: 'synthetic' })).status, 200);
}

async function fixture() {
  let resume;
  let wait;
  let title = 'Morning';
  const seen = [];
  const service = { id: 'saved', name: 'Sunday', serviceId: '1', serviceTypeId: '10' };
  const kiosk = createKiosk({
    config: { services: [service] },
    async services({ pathname }) {
      const path = pathname.split('/').at(-1);
      seen.push(path);
      const rows = {
        folders: [], service_types: [{ id: '10', attributes: { name: 'Sunday' } }],
        plans: [{ id: '2', attributes: { title } }],
        items: [{ id: '1', attributes: { title, length: 60 } }], plan_times: [],
      };
      await wait;
      return [200, { data: rows[path] }];
    },
  }).boot();
  await connect(kiosk.local);
  return {
    ...kiosk, seen,
    delay() { wait = new Promise(resolve => { resume = resolve; }); },
    finish() { resume(); },
    change() { title = 'Evening'; wait = undefined; },
  };
}

test('disconnect cancels an import and a newly connected picker gets its own results', async () => {
  const f = await fixture();
  f.delay();
  const pending = f.local('pco/import', { planIds: ['2'] });
  await turn();
  assert.ok(f.seen.includes('service_types'));
  assert.equal((await f.local('pco/oauth/disconnect', {})).status, 200);
  await connect(f.local);
  f.change();
  const fresh = f.local('pco/plans');
  await turn();
  f.finish();
  assert.equal((await pending).status, 409);
  assert.equal((await f.local('state')).data.services.length, 1);
  assert.equal(f.seen.filter(path => path === 'service_types').length, 2);
  assert.equal((await fresh).data.groups[0].serviceTypes[0].plans[0].title, 'Evening');
});

test('a slow preview and reload cannot replace playback after disconnect', async () => {
  const f = await fixture();
  const load = revision => f.local('timer', { action: 'load', id: 'saved', revision });
  const loaded = await load((await f.local('timer')).data.revision);
  const running = await f.local('timer', { action: 'start', revision: loaded.data.revision });
  assert.equal(running.status, 200);
  f.change();
  f.delay();
  const pending = load(running.data.revision);
  const preview = f.local('timer/plan?id=saved');
  await turn();
  assert.equal(f.seen.filter(path => path === 'items').length, 3);
  assert.equal((await f.local('pco/oauth', undefined, 'DELETE')).status, 200);
  f.finish();
  assert.equal((await pending).status, 409);
  assert.equal((await preview).status, 409);
  const { data } = await f.local('timer');
  assert.equal(data.revision, running.data.revision);
  assert.equal(data.deadline, running.data.deadline);
  assert.equal(f.display().title, 'Morning');
});
