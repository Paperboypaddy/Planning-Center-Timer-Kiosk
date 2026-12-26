'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');
const { connection, rules } = require('../server/propresenter');

const target = { address: '192.168.1.14', port: 1025 };
const intro = { itemId: '1', when: 'start', action: 'macro', value: 'Welcome_1-A' };
const warning = { itemId: '1', when: 'remaining', seconds: 5, action: 'stage', value: 'Wrap up 🎤' };
const over = { itemId: '1', when: 'overtime', action: 'clear' };
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, send, definitions = [intro, warning, over]) {
  let now = Date.parse('2026-08-09T13:59:59Z');
  let ticks = 0;
  const items = [{ title: 'Welcome', length: 10 }, { title: 'Talk', length: 30 }];
  const mock = await startMockPco({ items });
  t.after(() => mock.close());
  const calls = [];
  const kiosk = createKiosk({ now: () => now, elapsedMs: () => ticks, pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2',
    config: { services: [{ id: 'a', name: 'Morning', serviceTypeId: '10', serviceId: '90197325' }], pco: { apiKey: 'test' } },
    cueHttp(...args) { calls.push(args); return send?.(...args); } });
  let host = kiosk.boot();
  const local = (...args) => host.local(...args);
  const get = async (path = 'cues') => (await local(path)).data;
  const post = async (path, body) => {
    const { status, data } = await local(path, body);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  async function command(action, fields) {
    const timer = await get('timer');
    return post('timer', { action, id: 'a', revision: timer.revision, indexAtClick: timer.index, ...fields });
  }
  const loaded = await command('load');
  assert.equal(loaded.capabilities.cues, 1);
  assert.equal(loaded.automation.enabled, false);
  const info = await post('cues/connections', { revision: loaded.automation.revision, connection: target });
  const saved = await post('cues', { ...info, cues: definitions });
  const enable = async () => post('cues/enabled', { enabled: true, revision: (await get()).revision });
  await enable();
  return { get, post, command, enable, calls, saved, kiosk, local, items, phone: host.phone,
    advance(ms, correction = 0) { now += ms + correction; ticks += ms; },
    tick(ms = 0) { now += ms; ticks += ms; host.cueTick(); },
    restart() { host = kiosk.boot(); } };
}

test('only fixed actions, canonical private IPv4 addresses and bounded messages are accepted', () => {
  for (const address of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.100.2']) {
    assert.deepEqual(connection({ ...target, address, url: 'ignored' }), { ...target, address });
  }
  for (const address of ['localhost', '10.1', '10.0.0.256', '10.0.0.01', '10.0.0.1:80', '172.15.1.1', '172.32.0.1',
    '127.0.0.1', '169.254.1.1', '192.169.1.1', '::1', '192.168.1.1/other', ' 10.0.0.1']) {
    assert.equal(connection({ ...target, address }), null);
  }
  for (const port of [0, 65536, 0.1, '80']) assert.equal(connection({ ...target, port }), null);
  for (const bad of [{ action: 'http' }, { value: '../other' }, { value: 'x'.repeat(81) },
    { ...warning, seconds: 0 }, { ...warning, seconds: 86401 }, { ...warning, value: '🎤'.repeat(181) },
    { ...warning, value: ' ' }, { itemId: 'abc' }, { when: 'always' }]) {
    assert.equal(rules([{ ...intro, id: '1', ...bad }]), null);
  }
  assert.equal(rules([{ ...warning, id: '2', value: '🎤'.repeat(180) }]).length, 1);
});

test('ProPresenter timers start and stop only by saved ID, including on hold', async t => {
  const value = 'countdown_2-A';
  const f = await setup(t, null, [
    { ...intro, action: 'timerStart', value },
    { ...intro, action: 'timerStop', when: 'hold', value },
  ]);
  for (const invalid of ['', 'a/b', 'abc?x', '%2F', 'x'.repeat(81)]) {
    assert.equal((await f.local('cues', { ...f.saved, cues: [{ ...intro, action: 'timerStart', value: invalid }] })).status, 400);
  }
  await f.command('start');
  await f.command('hold');
  await flush();
  assert.deepEqual(f.calls, ['start', 'stop'].map(command => [
    target.address, target.port, 'GET', '/v1/timer/' + value + '/' + command, '',
  ]));
});

test('damaged delivery history disarms output without interrupting playback', async t => {
  const f = await setup(t);
  const running = await f.command('start');
  await flush();
  const saved = JSON.parse(f.kiosk.timerFile());
  saved.automation.used = {};
  f.kiosk.storage.set('host.timer.json', JSON.stringify(saved));
  f.restart();
  f.tick(5000);
  const timer = await f.get('timer');
  assert.equal(timer.deadline, running.deadline);
  assert.equal(timer.automation.enabled, false);
  assert.equal(f.calls.length, 1);
});

test('bundled host reserves before sending, restores after restart and keeps transport revisions stable', async t => {
  const f = await setup(t);
  const running = await f.command('start');
  assert.deepEqual(f.calls, [[target.address, target.port, 'GET', '/v1/macro/Welcome_1-A/trigger', '']]);
  assert.equal(running.automation.next.at, running.now + 5000);
  assert.equal(running.automation.next.cue.id, f.saved.cues[1].id);
  assert.equal((await f.get('state')).services[0].cues, undefined);
  f.restart();
  f.tick(5000);
  f.tick();
  await flush();
  assert.deepEqual(f.calls[1], [target.address, target.port, 'PUT', '/v1/stage/message', warning.value]);
  assert.equal((await f.get('timer')).revision, running.revision);
  await f.command('adjust', { seconds: 10 });
  await f.command('undo');
  f.restart();
  f.tick(5000);
  await flush();
  assert.deepEqual(f.calls[2], [target.address, target.port, 'DELETE', '/v1/stage/message', '']);
  await f.command('reset');
  await f.command('start');
  f.tick(10000);
  assert.equal(f.calls.length, 3);
  assert.deepEqual((await f.get()).recent.map(r => r.status), ['sent', 'sent', 'sent']);
  assert.equal((await f.get('timer')).automation.used, undefined);
});

test('scheduled cues are checked without a remote and old thresholds are missed once after sleep', async t => {
  const f = await setup(t, null, [intro, warning, { ...intro, itemId: '2', value: 'Talk' }]);
  const timer = await f.command('schedule', { timeId: 't2' });
  assert.equal(timer.automation.next.at, timer.now + 1000);
  f.advance(9000);
  f.restart();
  f.tick();
  assert.deepEqual((await f.get()).recent.map(r => r.status), ['missed', 'missed']);
  assert.equal(f.calls.length, 0);
  f.tick(2000);
  assert.equal(f.calls[0][3], '/v1/macro/Talk/trigger');
  f.restart();
  f.tick();
  assert.equal(f.calls.length, 1);
});

test('hold suppresses crossings, allows only hold/release actions and blocks manual tests', async t => {
  const f = await setup(t, null, [warning, { ...intro, when: 'hold' }, { ...over, when: 'release' }]);
  await f.command('start');
  f.advance(5100);
  await f.command('hold');
  f.tick(20000);
  assert.equal((await f.local('cues/test', { ...f.saved, id: f.saved.cues[0].id })).status, 409);
  assert.equal(f.calls.length, 1);
  await f.command('releaseHold');
  await f.command('start');
  f.tick(7000);
  assert.deepEqual(f.calls.map(call => call[2]), ['GET', 'DELETE']);
});

test('a slow or failed output never holds up playback and cannot update a replacement run', async t => {
  let finish;
  const f = await setup(t, (address, port, method) => {
    if (method === 'GET') return new Promise(resolve => { finish = resolve; });
    throw new Error('private upstream details');
  });
  await f.command('start');
  f.tick(5000);
  await flush();
  assert.deepEqual((await f.get()).recent, []);
  assert.equal(f.calls.length, 1);
  const testSend = await f.local('cues/test', { ...f.saved, id: f.saved.cues[1].id });
  assert.equal(testSend.status, 502);
  assert.doesNotMatch(JSON.stringify(testSend), /private upstream/);
  await f.command('pause');
  await f.command('load');
  finish();
  await flush();
  assert.deepEqual((await f.get()).recent, []);
  assert.equal((await f.get()).enabled, false);
});

test('failed automatic sends are final, with no retry or leaked error after restart', async t => {
  const f = await setup(t, async () => { throw new Error('private network response'); });
  await f.command('start');
  await flush();
  f.restart();
  await f.command('reset');
  await f.command('start');
  const status = await f.get();
  assert.equal(f.calls.length, 1);
  assert.equal(status.recent[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify(status), /private network response/);
});

test('stale edits, unmatched items, disabled intervals and explicit test sends', async t => {
  const f = await setup(t);
  const change = { ...f.saved, cues: [intro] };
  assert.equal((await f.local('cues', { ...change, serviceId: 'wrong' })).status, 409);
  for (const cues of [[{ ...intro, id: 'unknown' }], [{ ...intro, itemId: '9' }],
    Array(51).fill(intro), [f.saved.cues[0], f.saved.cues[0]]]) {
    assert.equal((await f.local('cues', { ...change, cues })).status, 400);
  }
  await f.post('cues/enabled', { enabled: false });
  await f.command('start');
  f.tick(5001);
  await f.enable();
  f.tick();
  assert.equal(f.calls.length, 0);
  const current = await f.post('cues', { ...change, revision: (await f.get()).revision });
  assert.equal(current.enabled, false);
  assert.equal((await f.local('cues', change)).status, 409);
  assert.equal((await f.local('cues/enabled', { enabled: true, revision: change.revision })).status, 409);
  await f.post('cues/test', { ...current, id: current.cues[0].id });
  assert.equal(f.calls.length, 1);
  f.items[0].sequence = 3;
  await f.command('load');
  await f.enable();
  await f.command('start');
  assert.equal(f.calls.length, 1);
  await f.command('jump', { index: 1 });
  assert.equal(f.calls.length, 2);
  f.items[0].item_type = 'header';
  await f.command('load');
  const unmatched = await f.get();
  assert.equal(unmatched.configured, false);
  assert.equal(unmatched.cues[0].itemId, '1');
  assert.equal((await f.local('cues/enabled', { enabled: true, revision: unmatched.revision })).status, 409);
  await f.post('cues', { ...unmatched, cues: [] });
  const removed = await f.post('cues/connections', { revision: (await f.get()).revision, connection: null });
  assert.equal(removed.connection, null);
});

test('viewers can inspect, operators can disarm and admins alone configure or test', async t => {
  const f = await setup(t);
  assert.equal((await f.phone()('cues')).status, 401);
  for (const role of ['admin', 'operator', 'viewer']) {
    const account = { username: role, password: 'synthetic-password', role };
    if (role === 'admin') await f.post('auth/setup', account);
    else await f.post('operators', account);
    const client = f.phone();
    assert.equal((await client('auth/login', account)).status, 200);
    const snapshot = (await client('cues')).data;
    assert.equal(snapshot.cues.length, 3);
    assert.deepEqual(snapshot.connection, role === 'admin' ? target : undefined);
    const write = role === 'admin' ? 200 : 403;
    assert.equal((await client('cues/test', { ...snapshot, id: snapshot.cues[0].id })).status, write);
    assert.equal((await client('cues', snapshot)).status, write);
    assert.equal((await client('cues/connections', { revision: (await f.get()).revision, connection: target })).status, write);
    assert.equal((await client('cues/enabled', { enabled: false })).status, role === 'viewer' ? 403 : 200);
  }
  assert.equal(f.calls.length, 1);
});

test('a second stop invalidates a pending enable even when cues are already off', async t => {
  const f = await setup(t);
  const off = await f.post('cues/enabled', { enabled: false });
  const delayed = { enabled: true, revision: off.revision };
  const stopped = await f.post('cues/enabled', { enabled: false });
  assert.notEqual(stopped.revision, off.revision);
  f.restart();
  assert.equal((await f.local('cues/enabled', delayed)).status, 409);
  assert.equal((await f.get()).enabled, false);
  assert.equal((await f.post('cues/enabled', { enabled: true, revision: stopped.revision })).enabled, true);
  assert.equal(f.calls.length, 0);
});

test('a stop wins against stale enable requests and cancels queued output across rearming', async t => {
  let finish;
  const f = await setup(t, () => new Promise(resolve => { finish = resolve; }),
    [intro, { ...over, when: 'start' }]);
  const running = await f.command('start');
  assert.equal(f.calls.length, 1);
  const off = await f.post('cues/enabled', { enabled: false, revision: 'old' });
  assert.notEqual(off.revision, running.automation.revision);
  assert.equal((await f.local('cues/enabled', { enabled: true, revision: running.automation.revision })).status, 409);
  await f.enable();
  finish();
  await flush();
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await f.get()).recent.map(row => row.status), ['missed', 'sent']);
  f.restart();
  f.tick();
  assert.equal((await f.get()).enabled, true);
  assert.equal(f.calls.length, 1);
});

test('automatic sends preserve order and check lateness again when a slow output finishes', async t => {
  for (const elapsed of [2000, 2001]) {
    let finish;
    const f = await setup(t, (address, port, method) => {
      if (method === 'PUT') return new Promise(resolve => { finish = resolve; });
    }, [{ ...warning, when: 'start' }, { ...over, when: 'start' }]);
    await f.command('start');
    await f.command('pause');
    assert.deepEqual(f.calls.map(call => call[2]), ['PUT']);
    f.advance(elapsed, elapsed === 2000 ? 3600000 : -3600000);
    finish();
    await flush();
    assert.deepEqual(f.calls.map(call => call[2]), elapsed === 2000 ? ['PUT', 'DELETE'] : ['PUT']);
    f.restart();
    assert.equal((await f.get()).recent[0].status, elapsed === 2000 ? 'sent' : 'missed');
  }
});

test('emergency hold cancels queued playback cues and preserves the hold action', async t => {
  let finish;
  const f = await setup(t, (address, port, method) => {
    if (method === 'GET') return new Promise(resolve => { finish = resolve; });
  }, [intro, { ...warning, when: 'start' }, { ...over, when: 'hold' }]);
  await f.command('start');
  await f.command('hold');
  finish();
  await flush();
  assert.deepEqual(f.calls.map(call => call[2]), ['GET', 'DELETE']);
  assert.deepEqual((await f.get()).recent.map(row => row.status), ['sent', 'missed', 'sent']);
});

test('moving a cue to a second item and back keeps both deliveries reserved', async t => {
  const f = await setup(t, null, [intro]);
  await f.command('start');
  for (const itemId of ['2', '1']) {
    const state = await f.get();
    await f.post('cues', { ...state, cues: [{ ...state.cues[0], itemId }] });
    await f.enable();
    await f.command('jump', { index: Number(itemId) - 1 });
    await f.command('reset');
    await f.command('start');
  }
  assert.equal(f.calls.length, 2);
  assert.deepEqual((await f.get()).recent.map(entry => entry.cue.itemId), ['2', '1']);
});

test('a failed atomic write cannot trigger output or advance the reservation', async t => {
  const f = await setup(t);
  const store = f.kiosk.storage;
  const save = store.set;
  store.set = () => { throw new Error('disk full'); };
  const timer = await f.get('timer');
  assert.equal((await f.local('timer', { action: 'start', revision: timer.revision })).status, 502);
  assert.equal(f.calls.length, 0);
  store.set = save;
  await f.command('start');
  await flush();
  store.set = () => { throw new Error('disk full'); };
  f.tick(5000);
  assert.equal(f.calls.length, 1);
  store.set = save;
  f.tick(2001);
  assert.equal((await f.get()).recent[0].status, 'missed');
  assert.equal(f.calls.length, 1);
});

test('hosts without a native output keep the previous protocol', async () => {
  const host = createKiosk().boot();
  assert.equal((await host.local('timer')).data.capabilities.cues, undefined);
  assert.equal((await host.local('cues')).status, 404);
});

test('undo after a paused restart moves the next cue without replaying the item start', async t => {
  const f = await setup(t);
  await f.command('start');
  await flush();
  f.advance(3000);
  const paused = await f.command('pause');
  assert.equal(paused.automation.next, null);
  f.advance(20000);
  f.restart();
  const restored = await f.command('undo');
  assert.equal(restored.remaining, 7000);
  assert.equal(restored.automation.next.at, restored.now + 2000);
  assert.deepEqual(f.calls.map(call => call[2]), ['GET']);

  f.tick(1999);
  assert.equal(f.calls.length, 1);
  f.tick(1);
  await flush();
  f.restart();
  f.tick();
  assert.deepEqual(f.calls.map(call => call[2]), ['GET', 'PUT']);
  const timer = await f.get('timer');
  assert.equal(timer.revision, restored.revision);
  assert.equal(timer.automation.next.at, restored.deadline);
  assert.equal(timer.automation.recent[0].at, restored.now + 2000);
  assert.equal((await f.get('timer/history')).active.actualMs, 5000);
});

test('a cue tick on its own uses elapsed playback across wall clock changes', async t => {
  const f = await setup(t, undefined, [warning, over]);
  await f.command('start');
  f.advance(4000, 3600000);
  f.tick();
  assert.equal(f.calls.length, 0);
  f.advance(1000, -7200000);
  f.tick();
  await flush();
  assert.deepEqual(f.calls.map(call => call[2]), ['PUT']);
  f.restart();
  f.tick(5000);
  await flush();
  assert.deepEqual(f.calls.map(call => call[2]), ['PUT', 'DELETE']);
});
