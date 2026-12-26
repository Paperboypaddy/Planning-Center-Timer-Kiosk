'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

const start = Date.parse('2026-08-09T14:00:00Z');

async function service(t) {
  let now = start;
  const mock = await startMockPco({ items: [{ title: 'Reading', length: 10 }, { title: 'Talk', length: 60 }] });
  t.after(() => mock.close());
  const fixture = createKiosk({
    now: () => now, pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2',
    config: { pco: { apiKey: 'synthetic' }, services: [
      { id: 'main', name: 'Morning', serviceTypeId: '10', serviceId: '90197325' },
    ] },
  });
  let kiosk = fixture.boot();
  const read = async () => (await kiosk.local('timer')).data;
  const send = (state, action, fields) => kiosk.local('timer', {
    action, revision: state.revision, indexAtClick: state.index, ...fields,
  });
  async function command(state, action, fields) {
    const result = await send(state, action, fields);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }
  const loaded = await command(await read(), 'load', { id: 'main' });
  return {
    loaded, read, send, command, display: () => kiosk.display(), file: fixture.timerFile,
    restart() { kiosk = fixture.boot(); },
    advance(ms) { now += ms; },
    deselect: revision => kiosk.local('deselect', { revision }),
  };
}

test('a slow reload may not undo an emergency hold or close its run', async t => {
  const s = await service(t);
  const running = await s.command(s.loaded, 'start');
  s.advance(2500);
  // Reload waits for both HTTP responses. The hold commits synchronously.
  const reload = s.send(running, 'load', { id: 'main' });
  const held = await s.command(running, 'hold');
  const saved = s.file();
  assert.equal((await reload).status, 409);
  assert.equal(s.file(), saved);
  assert.deepEqual(JSON.parse(saved).history, []);
  s.restart();
  // Playback survives a restart, but the controller belongs to a live session.
  const restored = await s.read();
  assert.notEqual(restored.control.revision, held.control.revision);
  assert.deepEqual(restored, { ...held, control: { ...held.control, revision: restored.control.revision } });
  assert.equal(s.display().remaining, 7500);
  assert.equal(s.display().hold, true);
});

test('an automatic item boundary invalidates position-dependent commands even with a current revision', async t => {
  const s = await service(t);
  const first = await s.command(s.loaded, 'schedule', { timeId: 't2' });
  assert.equal(first.index, 0);
  s.advance(10000);
  const second = await s.read();
  assert.equal(second.index, 1);
  assert.equal(first.revision, second.revision);
  const before = s.file();
  for (const action of ['jump', 'pause', 'reset', 'undo']) {
    assert.equal((await s.send(first, action, { index: 0 })).status, 409, action);
  }
  assert.equal(s.file(), before);
  const paused = await s.command(second, 'pause');
  assert.equal(paused.remaining, 60000);
  assert.equal(paused.schedule, null);
  s.advance(2500);
  s.restart();
  const restored = await s.command(paused, 'undo');
  assert.equal(restored.schedule, 't2');
  assert.equal(restored.deadline, start + 70000);
  assert.equal(restored.canUndo, false);
  assert.equal(restored.lastAction.undone, 'pause');
});

test('a rejected edit preserves the saved timer and its pending undo', async t => {
  const s = await service(t);
  const cue = '🎵'.repeat(180);
  const queued = await s.command(s.loaded, 'cue', { text: ' ' + cue + ' ' });
  assert.equal(s.display().view.cue, cue);
  const before = s.file();
  for (const [action, fields] of [
    ['cue', { text: cue + 'a' }], ['cue', { text: '  ' }],
    ['settings', { showNext: 'false', seconds: 2 }], ['settings', { showNext: true, seconds: 3601 }],
    ['adjust', { seconds: 86400 }], ['adjust', { seconds: 0 }], ['duration', { seconds: -1 }],
    ['duration', { seconds: 86401 }], ['jump', { index: 2 }], ['releaseHold', {}],
  ]) assert.equal((await s.send(queued, action, fields)).status, 400, action);
  assert.equal((await s.deselect(s.loaded.revision)).status, 409);
  assert.equal(s.file(), before);
  s.restart();
  const undone = await s.command(queued, 'undo');
  assert.equal(undone.lastAction.undone, 'cue');
  assert.equal(s.display().view.cue, '');
  assert.equal((await s.send(undone, 'undo')).status, 400);
});

test('the warning and next-item preferences survive an idle screen without bringing back its cue', async t => {
  const s = await service(t);
  const changed = await s.command(s.loaded, 'settings', { seconds: 0, showNext: false });
  const queued = await s.command(changed, 'cue', { text: 'Stand by' });
  assert.equal((await s.deselect(queued.revision)).status, 200);
  s.restart();
  assert.equal(s.display().active, false);
  const fresh = await s.command(await s.read(), 'load', { id: 'main' });
  assert.equal(fresh.warning, 0);
  assert.equal(fresh.showNext, false);
  assert.equal(fresh.canUndo, false);
  assert.equal(s.display().view.next, '');
  assert.equal(s.display().view.cue, '');
  await s.command(fresh, 'settings', { seconds: 3600, showNext: true });
  assert.equal(s.display().view.next, 'Next · Talk');
  assert.equal(s.display().warning, 3600);
});
