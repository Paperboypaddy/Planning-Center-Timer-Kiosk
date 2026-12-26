'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { tvFixture, tvPhone } = require('./helpers/tv-fixture');

// The TV starts the sample through the same local action used by the remote.
async function demo(fixture) {
  let now = Date.now();
  const host = (fixture ?? tvFixture('synthetic', () => now)).boot({ demo: true });
  vm.runInContext('Date', host).now = () => now;
  const screen = (addresses = []) => JSON.parse(host.serviceTimerDisplay(JSON.stringify(addresses)));
  async function remote(action, status = 200) {
    const reply = JSON.parse(await host.serviceTimerDemoAction(action));
    assert.equal(reply.status, status, action + ': ' + (reply.body?.error || reply.status));
    return reply.body;
  }
  async function pair() {
    await remote('pair');
    const qr = new URL(screen(['https://192.0.2.4:8443']).locator);
    const phone = tvPhone(host);
    const setupToken = qr.searchParams.get('setupToken');
    assert.equal((await phone('auth/setup', { username: 'Practice', password: 'temporary-demo', setupToken })).status, 200);
    return phone;
  }
  const sample = await remote('load');
  return { sample, remote, pair, screen, advance(ms) { now += ms; } };
}

test('a standalone demo works without a network, cycles through the service and resets', async () => {
  const { sample, remote, screen, advance } = await demo();
  assert.equal(screen().locator, null);
  assert.equal(screen().view.screen, 'timer');
  await remote('toggle');
  advance(10000);
  assert.equal(screen().remaining, 50000);
  await remote('timing');
  assert.equal(screen().deadline, Date.parse(sample.times[0].startsAt) + 60000);
  await remote('timing');
  assert.equal(screen().remaining, 50000);
  for (const [title, duration] of [['Announcements', 120], ['Message', 300], ['Closing', 90], ['Welcome', 60]]) {
    await remote('next');
    assert.equal(screen().title, title);
    assert.equal(screen().remaining, duration * 1000);
  }
  advance(60750);
  assert.equal(screen().remaining, -750);
  await remote('reset');
  assert.equal(screen().view.message, 'Paused');
  assert.equal(screen().remaining, 60000);
});

test('a phone chooses a rehearsal and the demo remote respects the phone’s selection and clear', async () => {
  const fixture = tvFixture();
  const { remote, pair, screen, sample } = await demo(fixture);
  const phone = await pair();
  const { groups } = (await phone('pco/plans')).data;
  const rehearsal = groups[0].serviceTypes[0].plans.find(plan => !plan.existing);
  const { created: [service] } = (await phone('pco/import', { planIds: [rehearsal.id] })).data;
  const preview = (await phone('timer/plan', { id: service.id })).data;
  const loaded = await phone('timer', { action: 'load', id: service.id, planHash: preview.planHash, revision: sample.revision });
  assert.equal(loaded.status, 200);
  assert.equal(screen().name, service.name);
  // A queued TV button from an earlier idle screen must not replace the rehearsal.
  await remote('load', 409);
  const next = await remote('next');
  assert.equal(next.id, service.id);
  assert.equal(next.lastAction.actor.username, 'TV demo');
  assert.equal((await phone('timer')).data.index, 1);
  assert.equal((await phone('deselect', { revision: next.revision })).status, 200);
  await remote('toggle', 409);
  assert.equal(screen().active, false);
  assert.deepEqual((await phone('timer/history')).data.runs.map(run => run.reason), ['deselect', 'replaced']);
  assert.equal((await remote('load')).id, sample.id);

  // Exit destroys the demo runtime. A new visit gets only the original sample.
  const fresh = await demo(fixture);
  assert.equal(fresh.screen().setupRequired, true);
  const newPhone = await fresh.pair();
  assert.deepEqual((await newPhone('state')).data.services.map(s => s.id), [sample.id]);
  assert.deepEqual((await newPhone('timer/history')).data.runs, []);
  assert.deepEqual(fixture.calls, []);
  assert.equal(fixture.storage.size, 0);
});

test('the demo TV can reload a removed sample and reuse a newly imported copy', async () => {
  const { remote, pair, sample, screen } = await demo();
  const phone = await pair();
  assert.equal((await phone('services/remove', { id: sample.id })).status, 200);
  assert.equal(screen().active, false);
  const restored = await remote('load');
  assert.equal(screen().view.screen, 'timer');
  assert.equal((await phone('services/remove', { id: restored.id })).status, 200);
  const { created: [copy] } = (await phone('pco/import', { planIds: ['12'] })).data;
  assert.notEqual(copy.id, sample.id);
  assert.equal((await remote('load')).id, copy.id);
  assert.deepEqual((await phone('state')).data.services, [copy]);
});
