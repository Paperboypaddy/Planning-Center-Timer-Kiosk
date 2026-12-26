'use strict';

// Exercise the same saved services from the kiosk's own window and a signed-in
// operator's phone against a synthetic church and a controlled clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

const sunday = '90197325';
const midweek = '90211110';
const wednesday = '/service_types/20/plans/' + midweek;
const operator = { username: 'stage', password: 'synthetic-stage' };

async function fixture(t, services = []) {
  const replies = new Map();
  const mock = await startMockPco({
    requiredAuth: 'synthetic-access',
    intercept(req, res, url) {
      const reply = replies.get(url.pathname.slice('/services/v2'.length));
      if (!reply) return false;
      res.writeHead(reply.status ?? 200).end(JSON.stringify(reply.body));
      return true;
    },
  });
  t.after(() => mock.close());
  let now = Date.now();
  const kiosk = createKiosk({ config: { services }, now: () => now, pcoBase: `http://127.0.0.1:${mock.port}/services/v2` });
  const host = kiosk.boot();
  const local = host.local;
  assert.equal((await local('auth/setup', { username: 'owner', password: 'synthetic-owner' })).status, 200);
  const { url } = (await local('pco/oauth/start', {})).data;
  const state = new URL(url).searchParams.get('state');
  assert.equal((await local('pco/oauth/finish', { code: 'fixture-code', state })).data.connected, true);
  assert.equal((await local('operators', { ...operator, role: 'operator' })).status, 200);
  const phone = host.phone();
  assert.equal((await phone('auth/login', operator)).data.account.role, 'operator');
  const reply = (path, body, status) => replies.set(path, { body, status });
  reply(wednesday + '/items', { data: [{ id: '10', attributes: { title: 'Choir', length: 120, sequence: 1 } }] });
  return { host, phone, local, reply, kiosk, advance(ms) { now += ms; }, paths: mock.requestedPaths };
}

test('a failed catalogue refresh leaves no partial imports, and two operators can retry the same plans', async t => {
  const { phone, local, reply, kiosk } = await fixture(t);
  const catalogue = (await phone('pco/plans')).data.groups;
  const chosen = catalogue.slice(0, 2).map(group => group.serviceTypes[0].plans[0].id);
  assert.deepEqual(chosen, [sunday, midweek]);

  // The weekend folder still responds. A broken midweek reply must not
  // silently turn this into a successful import of just the first service.
  const path = '/service_types/20/plans';
  reply(path, {});
  const failed = await phone('pco/import', { planIds: chosen });
  assert.equal(failed.status, 502);
  assert.equal(failed.data.code, 'invalid_response');
  assert.deepEqual((await local('state')).data.services, []);

  reply(path, { data: [{ id: midweek, attributes: { short_dates: 'Aug 12, 7:00 PM' } }] });
  const imports = await Promise.all([phone('pco/import', { planIds: [...chosen, sunday] }),
    local('pco/import', { planIds: [midweek, '90444444'] })]);
  const created = imports.flatMap(result => result.data.created);
  assert.deepEqual(created.map(s => s.serviceId).sort(), [sunday, midweek, '90444444']);
  assert.deepEqual(imports.flatMap(result => result.data.skipped), [{ id: midweek, reason: 'already exists' }]);
  const services = (await phone('state')).data.services;
  const restarted = kiosk.boot();
  assert.deepEqual((await restarted.local('state')).data.services, services);
  const saved = (await restarted.local('pco/plans')).data.groups
    .flatMap(group => group.serviceTypes.flatMap(type => type.plans)).filter(plan => plan.existing);
  assert.deepEqual(saved.map(plan => plan.id), [sunday, midweek, '90444444']);
});

test('a running service survives failed previews and loads until a complete replacement is ready', async t => {
  const { host, phone, local, reply, advance } = await fixture(t);
  const [morning, evening] = (await phone('pco/import', { planIds: [sunday, midweek] })).data.created;
  const idle = (await phone('timer')).data;
  const loaded = (await phone('timer', { action: 'load', id: morning.id, revision: idle.revision })).data;
  const running = (await phone('timer', { action: 'start', revision: loaded.revision })).data;
  const replace = { action: 'load', id: evening.id, revision: running.revision };
  const items = wednesday + '/items';
  for (const [body, status, expected] of [
    [{}, 503, 502],
    [{ data: [{ id: 'header', attributes: { item_type: 'header' } }] }, 200, 422],
    [{ data: [{ id: '10' }] }, 200, 502],
  ]) {
    reply(items, body, status);
    assert.equal((await phone('timer/plan', { id: evening.id })).status, expected);
    assert.equal((await local('timer', replace)).status, expected);
  }

  reply(items, { data: [
    { id: '20', attributes: { title: 'Closing', length: 60, sequence: 2 } },
    { id: '10', attributes: { title: 'Choir', length: 120, sequence: 1 } },
  ] });
  reply(wednesday + '/plan_times', { data: null });
  assert.equal((await local('timer', replace)).status, 502);
  advance(12500);
  assert.equal((await phone('timer')).data.revision, running.revision);
  const screen = host.display();
  assert.equal(screen.deadline - screen.now, 47500);
  assert.deepEqual((await phone('timer/history')).data.runs, []);

  // A plan without published times is valid for manual use.
  reply(wednesday + '/plan_times', { data: [] });
  const preview = (await phone('timer/plan?id=' + evening.id)).data;
  assert.deepEqual(preview.items.map(item => item.title), ['Choir', 'Closing']);
  assert.deepEqual(preview.times, []);
  const replaced = (await phone('timer', { ...replace, planHash: preview.planHash })).data;
  assert.equal(replaced.remaining, 120000);
  assert.equal(replaced.deadline, null);
  assert.equal(host.display().view.title, 'Choir');
  const { runs } = (await phone('timer/history')).data;
  assert.deepEqual(runs.map(run => [run.serviceId, run.actualMs, run.reason]), [[morning.id, 12500, 'replaced']]);
});

test('moving a published time affects the countdown only after reviewing and reloading the saved plan', async t => {
  const { phone, local, host, reply, advance } = await fixture(t);
  const [service] = (await phone('pco/import', { planIds: [midweek] })).data.created;
  const idle = (await phone('timer')).data;
  const publish = start => reply(wednesday + '/plan_times', { data: [
    { id: 'evening', attributes: { time_type: 'service', starts_at: new Date(start).toISOString() } },
  ] });
  const follow = revision => phone('timer', { action: 'schedule', timeId: 'evening', revision });
  const load = { action: 'load', id: service.id };
  publish(idle.now + 60000);
  const original = (await phone('timer', { ...load, revision: idle.revision })).data;
  const waiting = (await follow(original.revision)).data;
  assert.equal(waiting.deadline, idle.now + 60000);

  publish(idle.now + 180000);
  const update = (await phone('timer/plan/check')).data;
  assert.equal(update.changed, true);
  assert.equal(update.previousHash, original.planHash);
  assert.deepEqual(update.items, original.items);
  advance(60000);
  assert.equal(host.display().view.title, 'Choir');
  assert.equal((await local('timer')).data.revision, waiting.revision);
  const reloaded = (await phone('timer', { ...load, revision: waiting.revision, planHash: update.planHash })).data;
  const revised = (await follow(reloaded.revision)).data;
  assert.equal(revised.index, -1);
  assert.equal(revised.deadline, idle.now + 180000);
  assert.equal((await phone('timer/plan/check')).data.changed, false);
  assert.deepEqual((await phone('state')).data.services, [service]);
});

test('an older saved service resolves the matching plan even if an earlier type returns an unrelated plan', async t => {
  const id = 'saved-before-types';
  const { phone, reply, paths } = await fixture(t, [{ id, name: 'Rehearsal', serviceId: midweek }]);
  reply('/service_types/10/plans', { data: [{ id: sunday, attributes: { title: 'Sunday' } }] });
  const preview = await phone('timer/plan', { id });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.items[0].title, 'Choir');
  const queries = paths.filter(path => path.includes('/plans?')).map(path => new URL(path, 'http://localhost').searchParams);
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.equal(query.get('where[id]'), midweek);
    assert.equal(query.getAll('per_page').length, 1);
  }
});
