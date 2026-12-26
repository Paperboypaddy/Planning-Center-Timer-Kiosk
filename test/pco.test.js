'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { fingerprint } = require('../server/timer-history');
const { listItems, listPlans, listPlanGroups, listPlanTimes, resolveServiceTypeId, PcoError } = require('../server/pco');
const { startMockPco } = require('./helpers/mock-pco');

const before = beforeEach || ((fn) => fn);

before(() => {
  delete process.env.KIOSK_PCO_API_BASE;
});

test('listPlans returns normalized upcoming plans across service types', async () => {
  const mock = await startMockPco();
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    const plans = await listPlans({ apiKey: 'token-123' });
    assert.equal(plans.length, 4);
    assert.deepEqual(plans.map((p) => p.id), ['90197325', '90211110', '90197331', '90444444']);
    assert.equal(plans[0].serviceTypeName, 'Sunday 9am');
    assert.equal(plans[0].shortDates, 'Aug 9, 9:00 AM');
    assert.equal(plans[1].serviceTypeName, 'Wednesday Night');
    // plans are sorted by sort_date
    assert.ok(plans[0].sortDate <= plans[1].sortDate);
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlanGroups segments plans by Service Folder, then Service Type', async () => {
  const mock = await startMockPco();
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    const groups = await listPlanGroups({ apiKey: 'token-123' });
    assert.equal(groups.length, 3);

    const weekend = groups.find((g) => g.name === 'Weekend');
    assert.equal(weekend.serviceTypes.length, 1);
    assert.equal(weekend.serviceTypes[0].name, 'Sunday 9am');
    assert.equal(weekend.serviceTypes[0].plans.length, 2);
    assert.equal(weekend.serviceTypes[0].plans[0].folderName, 'Weekend');

    const midweek = groups.find((g) => g.name === 'Midweek');
    assert.equal(midweek.serviceTypes[0].name, 'Wednesday Night');
    assert.equal(midweek.serviceTypes[0].plans.length, 1);

    const unfiled = groups.find((g) => g.name === 'Unfiled');
    assert.ok(unfiled);
    assert.equal(unfiled.serviceTypes[0].name, 'Unfiled Service');
    assert.equal(unfiled.serviceTypes[0].plans[0].id, '90444444');
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlans sends Bearer auth for a personal access token', async () => {
  const mock = await startMockPco({ requiredAuth: 'pat-abc123' });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    const plans = await listPlans({ apiKey: 'pat-abc123' });
    assert.equal(plans.length, 4);
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlans sends Basic auth for app_id:secret', async () => {
  const mock = await startMockPco({ requiredAuth: 'app_123:secret_456' });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    const plans = await listPlans({ apiKey: 'app_123:secret_456' });
    assert.equal(plans.length, 4);
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlans throws a PcoError with code unauthorized on 401', async () => {
  const mock = await startMockPco({ requiredAuth: 'correct' });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    await assert.rejects(() => listPlans({ apiKey: 'wrong' }), (err) => {
      assert.ok(err instanceof PcoError);
      assert.equal(err.code, 'unauthorized');
      return true;
    });
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlans throws a PcoError with code rate_limited on 429', async () => {
  const mock = await startMockPco({ rateLimited: true });
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    await assert.rejects(() => listPlans({ apiKey: 'x' }), (err) => {
      assert.ok(err instanceof PcoError);
      assert.equal(err.code, 'rate_limited');
      assert.equal(err.retryAfter, 10);
      return true;
    });
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('listPlanTimes returns service and rehearsal times for a plan', async () => {
  const mock = await startMockPco();
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    const times = await listPlanTimes('90197325', '10', { apiKey: 'k' });
    assert.equal(times.length, 2);
    assert.equal(times.find((t) => t.timeType === 'service').startsAt, '2026-08-09T09:00:00-05:00');
    assert.equal(times.find((t) => t.timeType === 'rehearsal').startsAt, '2026-08-08T18:00:00-05:00');
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('resolveServiceTypeId finds the service type a plan belongs to', async () => {
  const mock = await startMockPco();
  process.env.KIOSK_PCO_API_BASE = `http://127.0.0.1:${mock.port}/services/v2`;
  try {
    assert.equal(await resolveServiceTypeId('90197331', { apiKey: 'k' }), '10');
    assert.equal(await resolveServiceTypeId('90211110', { apiKey: 'k' }), '20');
    assert.equal(await resolveServiceTypeId('99999999', { apiKey: 'k' }), null);
  } finally {
    delete process.env.KIOSK_PCO_API_BASE;
    await mock.close();
  }
});

test('short Planning Center pages keep all service items and times', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    const offset = Number(searchParams.get('offset'));
    const rows = pathname.endsWith('/items')
      ? [{ title: 'Welcome', length: 60 }, { title: 'Talk', length: 300 }]
      : [{ time_type: 'rehearsal' }, { time_type: 'service' }];
    const data = rows.slice(offset, offset + 1).map(attributes => ({ attributes }));
    const meta = offset === 0 ? { next: { offset: 1 } } : {};
    return { ok: true, json: async () => ({ data, meta }) };
  });
  const items = await listItems('12', '1');
  assert.deepEqual(items.map(item => item.title), ['Welcome', 'Talk']);
  const times = await listPlanTimes('12', '1');
  assert.deepEqual(times.map(time => time.timeType), ['rehearsal', 'service']);
});

test('a repeated offset fails the import instead of returning duplicate rows', async t => {
  const page = { data: [{ attributes: {} }], meta: { next: { offset: 0 } } };
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => page }));
  await assert.rejects(listPlanTimes('12', '1'), PcoError);
  assert.equal(request.mock.callCount(), 1);
});

test('plan changes depend on which service times are excluded, regardless of response order', async t => {
  const data = [{ id: '1', attributes: { title: 'Welcome', length: 60 } }];
  const excluded = id => ({ type: 'ItemTime', attributes: { exclude: true },
    relationships: { item: { data: { id: '1' } }, plan_time: { data: { id } } } });
  const included = [excluded('am'), excluded('pm')];
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ data, included }) }));
  const read = async () => fingerprint(await listItems('12', '1'), []);
  const original = await read();
  included.reverse();
  assert.equal(await read(), original);
  included.pop();
  assert.notEqual(await read(), original);
});
