'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMockPco } = require('./helpers/mock-pco');
const { createKiosk } = require('./helpers/kiosk');

function start(mock, apiKey) {
  const fixture = createKiosk({ config: { pco: { apiKey } }, pcoBase: `http://127.0.0.1:${mock.port}/services/v2` });
  return fixture.boot();
}

test('a key from an older release keeps working until Planning Center sign-in', async t => {
  const mock = await startMockPco();
  t.after(() => mock.close());
  const { local } = start(mock, 'pat-abc123');
  let r = await local('pco/status');
  assert.deepEqual(r.data, { configured: true, connected: false, oauthSupported: true, signInRequired: true, organization: null, legacyKey: true });
  r = await local('state');
  assert.equal(r.data.capabilities.pcoOAuth, 1);
  assert.doesNotMatch(JSON.stringify(r.data), /pat-abc123/);
  // Keys can no longer be added.
  assert.equal((await local('pco/config', { apiKey: 'new' }, 'PUT')).status, 404);

  // Plans come in folders, then service types.
  const flatten = groups => groups.flatMap(group => group.serviceTypes.flatMap(type => type.plans));
  let plans = flatten((await local('pco/plans')).data.groups);
  assert.equal(plans.length, 4);
  assert.equal(plans.some(plan => plan.existing), false);
  r = await local('pco/import', { planIds: ['90197325', '90211110'] });
  assert.equal(r.data.created.length, 2);
  assert.equal(r.data.skipped.length, 0);
  plans = flatten((await local('pco/plans')).data.groups);
  assert.deepEqual(plans.filter(plan => plan.existing).map(plan => plan.id), ['90197325', '90211110']);
  r = await local('pco/import', { planIds: ['90197325', '99999999'] });
  assert.equal(r.data.created.length, 0);
  assert.deepEqual(r.data.skipped.map(item => item.reason), ['already exists', 'not found']);
  const { services } = (await local('state')).data;
  assert.equal(services.length, 2);
  assert.equal(services.find(service => service.serviceId === '90197325').name, 'Sunday 9am \u00b7 Aug 9, 9:00 AM');

  // Without a sign-in or an old key there is nothing to read plans with.
  assert.equal((await start(mock, null).local('pco/plans')).status, 400);
});

test('the bundled kiosk reads both older key formats from the environment', async t => {
  for (const legacyKey of ['environment-key', 'app:synthetic', 'app:synthétic']) {
    const mock = await startMockPco({ requiredAuth: legacyKey });
    t.after(() => mock.close());
    const kiosk = createKiosk({ device: { legacyKey }, pcoBase: `http://127.0.0.1:${mock.port}/services/v2` }).boot();
    assert.equal((await kiosk.local('pco/plans')).status, 200);
  }
});

test('Planning Center errors reach the phone with a code', async t => {
  for (const [options, status, code] of [[{ requiredAuth: 'correct' }, 401, 'unauthorized'], [{ rateLimited: true }, 429, 'rate_limited']]) {
    const mock = await startMockPco(options);
    t.after(() => mock.close());
    const reply = await start(mock, 'wrong').local('pco/plans');
    assert.deepEqual([reply.status, reply.data.code], [status, code]);
  }
});
