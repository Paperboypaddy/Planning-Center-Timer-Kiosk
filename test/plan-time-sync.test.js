'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');
const { listPlanTimes, PcoError } = require('../server/pco');

test('the scheduler and timer both find the service after several short rehearsal pages', async t => {
  const start = Date.parse('2026-08-09T14:00:00Z');
  const key = 'example:synthetic';
  let failLast = false;
  const mock = await startMockPco({
    requiredAuth: key,
    intercept(req, res, url) {
      if (!url.pathname.endsWith('/plan_times')) return false;
      const offset = Number(url.searchParams.get('offset'));
      const last = offset === 3;
      const attributes = {
        time_type: last ? 'service' : 'rehearsal',
        starts_at: new Date(start - (3 - offset) * 3600000).toISOString(),
      };
      res.end(JSON.stringify(last && failLast ? { data: null } : {
        data: [{ id: String(offset + 1), attributes }],
        meta: last ? {} : { next: { offset: offset + 1 } },
      }));
      return true;
    },
  });
  t.after(() => mock.close());
  const fixture = createKiosk({
    now: () => start, device: { cec: true }, pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2',
    config: { pco: { apiKey: key }, tv: { autoOn: true, leadMinutes: 0 },
      services: [{ id: 'morning', name: 'Sunday', serviceId: '90197325' }] },
    commands: { tv: () => ({ ok: true }) },
  });
  const { tick, local, display } = fixture.boot();
  await tick();
  await tick();
  assert.deepEqual(fixture.ran, [{ name: 'tv', command: 'on' }]);
  assert.equal(fixture.config().services[0].serviceTypeId, '10');

  const load = { action: 'load', id: 'morning' };
  const loaded = await local('timer', { ...load, revision: (await local('timer')).data.revision });
  assert.equal(loaded.data.planTimeId, '4');
  const running = await local('timer', { action: 'schedule', timeId: '4', revision: loaded.data.revision });
  assert.equal(running.data.deadline, start + 60000);

  // A later refresh must not replace the service with just its rehearsals.
  failLast = true;
  const result = await local('timer', { ...load, revision: running.data.revision });
  assert.equal(result.status, 502);
  assert.equal((await local('timer')).data.revision, running.data.revision);
  assert.equal(display().deadline, running.data.deadline);
});

test('an endless list of plan times fails at the service order limit without returning partial times', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const offset = ++calls;
    return { ok: true, json: async () => ({
      data: [{ id: String(offset), attributes: {} }], meta: { next: { offset } },
    }) };
  });
  await assert.rejects(listPlanTimes('12', '1'), PcoError);
  assert.equal(calls, 100);
});
