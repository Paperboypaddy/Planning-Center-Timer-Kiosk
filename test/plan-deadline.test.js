'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createKiosk } = require('./helpers/kiosk');

const rows = (data, meta) => new Response(JSON.stringify({ data, meta }));
const item = title => ({ id: '1', attributes: { title, length: 60, sequence: 1 } });
function fixture(t, reply) {
  const clock = { now: Date.parse('2030-01-01T00:00:00Z'), elapsed: 0 };
  t.mock.method(globalThis, 'fetch', url => reply(new URL(url), clock));
  const device = createKiosk({ now: () => clock.now, elapsedMs: () => clock.elapsed,
    pcoBase: 'https://mock.invalid', config: { pco: { apiKey: 'synthetic' },
      services: [{ id: 'a', serviceId: '12', serviceTypeId: '11', name: 'Morning' }] } });
  return { clock, device, ...device.boot() };
}

test('a plan that arrives after sleep cannot replace a running service', async t => {
  let slow = false, resume;
  const suspended = new Promise(resolve => { resume = resolve; });
  const { local, display, clock, device } = fixture(t, url => {
    if (url.pathname.endsWith('/plan_times')) return rows([]);
    if (slow) return suspended;
    return rows([item('Welcome')]);
  });
  const load = revision => local('timer', { revision, action: 'load', id: 'a' });
  const loaded = await load((await local('timer')).data.revision);
  const running = await local('timer', { revision: loaded.data.revision, action: 'start' });
  assert.equal(running.status, 200);
  const saved = device.timerFile();

  slow = true;
  const pending = load(running.data.revision);
  await nextTurn();
  clock.elapsed += 20000;
  clock.now += 20000;
  const screen = display();
  assert.equal(screen.deadline - screen.now, 40000);
  assert.equal((await local('timer')).data.revision, running.data.revision);
  resume(rows([item('Late result')]));
  const late = await pending;
  assert.equal(late.status, 502);
  assert.match(late.data.error, /too long/);
  assert.equal(device.timerFile(), saved);
  assert.equal(display().title, 'Welcome');

  slow = false;
  assert.equal((await load(running.data.revision)).status, 200);
});

test('plan pages share one timeout even if the wall clock moves', async t => {
  const offsets = [];
  let delay = 10001;
  const { local } = fixture(t, (url, clock) => {
    if (url.pathname.endsWith('/plan_times')) return rows([]);
    const offset = Number(url.searchParams.get('offset'));
    offsets.push(offset);
    clock.elapsed += delay;
    clock.now += delay > 10000 ? -3600000 : 3600000;
    return rows([item('Part ' + offset)], offset < 100 ? { next: { offset: 100 } } : {});
  });
  assert.equal((await local('timer/plan?id=a')).status, 502);
  assert.deepEqual(offsets, [0, 100]);
  delay = 9999;
  const retry = await local('timer/plan?id=a');
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.data.items.map(i => i.title), ['Part 0', 'Part 100']);
});

for (const failure of ['timeout', 'unreachable']) {
  test(`catalogue ${failure} stops queued requests and cannot partially import services`, async t => {
    const lookups = [];
    let offline = true;
    const types = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), attributes: { name: 'Type ' + i } }));
    const { local } = fixture(t, async (url, clock) => {
      if (url.pathname.endsWith('/folders')) return rows([]);
      if (url.pathname.endsWith('/service_types')) return rows(types);
      const id = url.pathname.split('/')[2];
      lookups.push(id);
      await nextTurn();
      if (offline && id === '1') {
        if (failure === 'unreachable') throw new Error('Connection dropped');
        clock.elapsed += 20000;
      }
      return rows([{ id, attributes: { title: 'Service ' + id } }]);
    });
    const attempt = () => local('pco/import', { planIds: ['1', '10'] });
    const result = await attempt();
    assert.equal(result.status, 502);
    assert.equal(result.data.code, failure);
    // The other three in-flight requests can still complete after the error.
    await nextTurn();
    assert.deepEqual(lookups, ['1', '2', '3', '4']);
    assert.equal((await local('state')).data.services.length, 1);
    offline = false;
    const retry = await attempt();
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.data.created.map(s => s.serviceId), ['1', '10']);
  });
}
