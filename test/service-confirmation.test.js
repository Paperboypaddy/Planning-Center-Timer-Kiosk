'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

function fixture() {
  return createKiosk({
    config: { pco: { apiKey: 'synthetic' }, services: [
      { id: 'saved', name: 'Sunday', serviceId: '1', serviceTypeId: '10' },
      { id: 'other', name: 'Evening', serviceId: '2', serviceTypeId: '10' },
    ] },
    services: ({ pathname }) => [200, { data: pathname.endsWith('/items')
      ? [{ id: '1', attributes: { title: 'Welcome', length: 60 } }] : [] }],
  });
}

test('a saved-service dialog cannot delete a newly loaded service after a restart', async () => {
  const f = fixture();
  const { local } = f.boot();
  const dialog = (await local('state')).data;
  const revision = (await local('timer')).data.revision;
  const loaded = await local('timer', { action: 'load', id: 'saved', revision });
  assert.equal(loaded.status, 200);
  const restarted = f.boot();
  assert.equal((await restarted.local('services/remove', { id: 'saved', revision })).status, 409);
  assert.equal(dialog.timerRevision, revision);
  assert.equal((await restarted.local('state')).data.services.length, 2);
  assert.ok(restarted.display().active);
  assert.deepEqual((await restarted.local('timer/history')).data.runs, []);
  const current = (await restarted.local('state')).data;
  assert.equal(current.timerRevision, loaded.data.revision);
  assert.equal((await restarted.local('services/remove', { id: 'saved', revision: current.timerRevision })).status, 200);
  assert.equal(restarted.display().active, false);
  assert.equal((await restarted.local('timer/history')).data.runs[0].reason, 'deleted');
  assert.equal((await restarted.local('services/remove', { id: 'other' })).status, 200);
});

test('a second operator cannot clear or replace a timer after a new hold is released', async () => {
  const { local } = fixture().boot();
  const send = async (action, revision) => {
    const reply = await local('timer', { action, id: 'saved', revision });
    assert.equal(reply.status, 200);
    return reply.data.revision;
  };
  const loaded = await send('load', (await local('timer')).data.revision);
  const held = await send('hold', loaded);
  assert.equal((await local('services/remove', { id: 'saved', revision: held })).data.code, 'held');
  const released = await send('releaseHold', held);
  for (const revision of [loaded, held, '', null]) {
    assert.equal((await local('deselect', { revision })).status, 409);
    assert.equal((await local('timer', { action: 'load', id: 'other', revision })).status, 409);
  }
  assert.equal((await local('state')).data.activeServiceId, 'saved');
  assert.equal((await local('deselect', { revision: released })).status, 200);
});

for (const failedFile of ['host.config', 'host.timer.json.tmp']) {
  test('failed removal keeps the running service and history intact when writing ' + failedFile, async () => {
    const f = fixture();
    const { local } = f.boot();
    const loaded = await local('timer', { action: 'load', id: 'saved', revision: (await local('timer')).data.revision });
    const { data: running } = await local('timer', { action: 'start', revision: loaded.data.revision });
    const remove = { id: 'saved', revision: running.revision };
    const write = f.storage.set.bind(f.storage);
    f.storage.set = (name, value) => {
      if (name === failedFile) throw new Error('Synthetic disk error');
      return write(name, value);
    };
    const reply = await local('services/remove', remove);
    assert.ok(reply.status >= 500);
    assert.equal((await local('timer')).data.deadline, running.deadline);
    f.storage.set = write;
    const rebooted = f.boot();
    const { data } = await rebooted.local('state');
    assert.deepEqual(data.services.map(s => s.id), ['saved', 'other']);
    assert.equal(data.activeServiceId, 'saved');
    assert.equal((await rebooted.local('timer')).data.revision, running.revision);
    assert.equal((await rebooted.local('timer/history')).data.runs.length, 0);
    assert.equal((await rebooted.local('services/remove', remove)).status, 200);
    assert.equal((await rebooted.local('timer/history')).data.runs.length, 1);
  });
}

test('failure to restore the list reports the partial removal and leaves playback alone', async () => {
  const f = fixture();
  const { local } = f.boot();
  const loaded = await local('timer', { action: 'load', id: 'saved', revision: (await local('timer')).data.revision });
  const write = f.storage.set.bind(f.storage);
  let failed = false;
  f.storage.set = (name, value) => {
    if (name === 'host.timer.json.tmp') failed = true;
    if (failed) throw new Error('Synthetic disk error');
    return write(name, value);
  };
  const reply = await local('services/remove', { id: 'saved', revision: loaded.data.revision });
  assert.equal(reply.status, 500);
  assert.match(reply.data.error, /saved service was removed/);
  assert.equal((await local('timer')).data.revision, loaded.data.revision);
  assert.deepEqual((await local('state')).data.services.map(s => s.id), ['other']);
});
