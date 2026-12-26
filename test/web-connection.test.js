'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');

const timer = { revision: 'first', now: 1700000000000, account: { role: 'operator' },
  items: [{ title: 'Song', seconds: 180 }], index: 0, remaining: 180000, deadline: null };
const started = { ...timer, revision: 'second', deadline: timer.now + timer.remaining };
const failure = (status, code) => Object.assign(new Error('Kiosk response'), { status, code });

// Drive the poll and timeout clocks explicitly. Each request consumes one reply,
// which can be held until after a later response to exercise stale completions.
async function panel(...replies) {
  const { createConnection } = await import('../web/connection.mjs');
  const calls = [], states = [], tasks = new Map();
  let time = 0;
  const clock = {
    setTimeout(fn, delay) { tasks.set(fn, delay); return fn; },
    clearTimeout(fn) { tasks.delete(fn); },
  };
  async function request(path, body, { signal }) {
    calls.push({ path, body, signal });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return typeof reply === 'function' ? reply(signal) : reply;
  }
  const connection = createConnection({ request, onChange: state => states.push(state), clock, now: () => time });
  await connection.start();
  return { ...connection, calls, states,
    get state() { return states.at(-1); },
    get pending() { return tasks.size; },
    sleep(ms) { time += ms; },
    async next(ms) {
      assert.equal(tasks.size, 1);
      const [[run, delay]] = tasks;
      assert.equal(delay, ms);
      tasks.delete(run);
      time += delay;
      run();
      await tick();
    },
  };
}

test('handoff uses the ownership revision, then reads the full timer before accepting playback', async () => {
  const control = { enabled: true, revision: 'free', holder: null, mine: false };
  const taken = { ...control, revision: 'owned', holder: 'Pat', mine: true };
  const p = await panel({ ...timer, control }, taken, { ...timer, control: taken }, started);
  assert.equal(await p.command({ action: 'start' }), false);
  const taking = p.command({ action: 'take' });
  assert.equal(await p.command({ action: 'take' }), false);
  assert.equal(await taking, true);
  assert.equal(p.state.timer.control.mine, true);
  assert.equal(await p.command({ action: 'start' }), true);
  assert.deepEqual(p.calls.map(({ path, body }) => [path, body]), [
    ['/api/timer', undefined], ['/api/timer/control', { action: 'take', revision: 'free' }],
    ['/api/timer', undefined], ['/api/timer', { action: 'start', revision: 'first', indexAtClick: 0 }],
  ]);
});

test('a contested handoff refreshes once without resending or blocking an emergency hold', async () => {
  const control = { enabled: true, revision: 'first', holder: null, mine: false };
  const other = { ...timer, control: { ...control, revision: 'second', holder: 'Another operator' } };
  const p = await panel({ ...timer, control }, failure(409, 'changed'), other, { ...other, hold: {} });
  assert.equal(await p.command({ action: 'take' }), false);
  assert.equal(p.state.timer, other);
  assert.equal(await p.command({ action: 'release' }), false);
  assert.equal(await p.command({ action: 'hold' }), true);
  assert.deepEqual(p.calls.map(call => call.body?.action), [undefined, 'take', undefined, 'hold']);
});

test('poll failures freeze the last snapshot, back off and recover without sending commands', async () => {
  const delays = [1000, 2000, 4000, 8000, 15000, 15000];
  const p = await panel(timer, ...delays.map(() => new Error()), started, new Error(), timer);
  assert.equal(p.states[0].phase, 'connecting');
  await p.next(1000);
  let deadline = 1000;
  for (const delay of delays) {
    deadline += delay;
    assert.equal(p.state.retryAt, deadline);
    assert.equal(p.state.phase, 'offline');
    assert.equal(p.state.retrying, true);
    assert.equal(p.state.timer, timer);
    assert.equal(p.state.receivedAt, 0);
    assert.equal(await p.command({ action: 'start' }), false);
    await p.next(delay);
  }
  assert.equal(p.state.phase, 'online');
  assert.equal(p.state.timer, started);
  assert.equal(p.state.receivedAt, 46000);
  assert.equal(p.state.retryAt, null);
  assert.equal(p.state.message, '');
  await p.next(1000);
  await p.next(1000);
  assert.equal(p.state.phase, 'online');
  assert.ok(p.calls.every(call => !call.body));
});

test('retry deadlines clear during a reconnect and manual retry replaces automatic backoff', async () => {
  let fail;
  const p = await panel(failure(0, 'remote_unavailable'), new Promise((_, reject) => { fail = reject; }), timer);
  assert.match(p.state.message, /local remote.+new link/);
  assert.equal(p.state.retryAt, 1000);
  await p.next(1000);
  assert.equal(p.state.phase, 'offline');
  assert.equal(p.state.retrying, true);
  assert.equal(p.state.retryAt, null);
  fail(failure(502, 'kiosk_unavailable'));
  await tick();
  assert.match(p.state.message, /kiosk.+power and network/);
  assert.equal(p.state.retryAt, 3000);
  const retry = p.retry();
  assert.equal(p.state.phase, 'connecting');
  assert.equal(p.state.retryAt, null);
  await retry;
  assert.equal(p.state.phase, 'online');
  assert.equal(p.state.message, '');
  assert.equal(p.pending, 1);
});

test('both kinds of interrupted connection preserve unconfirmed commands without replay', async () => {
  for (const code of ['remote_unavailable', 'kiosk_unavailable']) {
    const p = await panel(timer, failure(code === 'remote_unavailable' ? 0 : 502, code), started);
    assert.equal(await p.command({ action: 'load', id: 'morning' }), false);
    assert.equal(p.state.phase, 'offline');
    assert.equal(p.state.code, code);
    assert.match(p.state.message, /did not confirm/);
    await p.next(1000);
    assert.equal(p.state.code, 'unconfirmed');
    assert.equal(p.state.timer, started);
    assert.equal(p.calls.filter(call => call.body).length, 1);
  }
});

test('a kiosk-reported load failure refreshes the timer and keeps its explanation', async () => {
  const error = failure(502, 'load_failed');
  error.message = 'Check the Planning Center connection.';
  const p = await panel(timer, error, started);
  assert.equal(await p.command({ action: 'load', id: 'morning' }), false);
  assert.equal(p.state.phase, 'online');
  assert.equal(p.state.timer, started);
  assert.equal(p.state.message, error.message);
  assert.equal(p.state.code, 'load_failed');
  assert.ok(!p.states.some(state => state.phase === 'offline'));
  assert.deepEqual(p.calls.map(call => call.body?.action), [undefined, 'load', undefined]);
});

test('a late poll cannot overwrite a command, including while a tab resumes', async () => {
  let finish;
  const p = await panel(timer, new Promise(resolve => { finish = resolve; }), started);
  await p.next(1000);
  const command = p.command({ action: 'start', revision: 'wrong', indexAtClick: -1 });
  assert.equal(p.state.busy, true);
  assert.ok(p.calls[1].signal.aborted);
  p.resume();
  assert.equal(await p.command({ action: 'start' }), false);
  assert.equal(await command, true);
  finish(timer);
  await tick();
  assert.equal(p.state.timer, started);
  assert.equal(p.state.busy, false);
  assert.equal(p.calls.length, 3);
  assert.deepEqual(p.calls[2].body, { action: 'start', revision: 'first', indexAtClick: 0 });
});

test('rejected commands refresh permissions and preserve feedback until dismissed', async () => {
  const viewer = { ...started, account: { role: 'viewer' } };
  const p = await panel(timer, failure(409, 'held'), viewer, viewer);
  assert.equal(await p.command({ action: 'start' }), false);
  assert.equal(p.states.at(-2).phase, 'connecting');
  assert.equal(p.state.timer, viewer);
  assert.equal(p.state.code, 'held');
  assert.equal(await p.command({ action: 'pause' }), false);
  await p.next(1000);
  assert.equal(p.state.message, 'Kiosk response');
  p.dismiss();
  assert.equal(p.state.message, '');
  assert.equal(p.calls.filter(call => call.body).length, 1);
});

test('timeout and lost acknowledgement never retry a write', async () => {
  const slow = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error())));
  const p = await panel(timer, slow, started, failure(502), timer);
  const load = p.command({ action: 'load', id: 'morning' });
  await p.next(30000);
  assert.equal(await load, false);
  assert.equal(p.state.phase, 'offline');
  assert.match(p.state.message, /did not confirm/);
  await p.retry();
  assert.equal(p.state.timer, started);
  assert.equal(p.state.code, 'unconfirmed');
  assert.equal(await p.command({ action: 'pause' }), false);
  await p.next(1000);
  assert.equal(p.state.code, 'unconfirmed');
  assert.deepEqual(p.calls.map(call => call.body?.action), [undefined, 'load', undefined, 'pause', undefined]);
});

test('stale confirmations, suspended tabs and old snapshots require a second deliberate action', async () => {
  const p = await panel(timer, started, timer);
  assert.equal(await p.command({ action: 'deselect' }, 'earlier'), false);
  assert.equal(p.state.code, 'changed');
  const resume = p.resume();
  assert.equal(p.state.phase, 'connecting');
  assert.equal(await p.command({ action: 'start' }), false);
  await resume;
  p.sleep(10000);
  assert.equal(await p.command({ action: 'pause' }), false);
  assert.equal(p.state.code, 'stale');
  assert.ok(p.calls.every(call => !call.body));
});

test('delayed polls cannot refresh playback before the timeout callback runs', async t => {
  let wall = 0;
  t.mock.method(Date, 'now', () => wall);
  for (const sleep of ['tab', 'computer']) {
    let finish;
    const p = await panel(timer, new Promise(resolve => { finish = resolve; }), started);
    await p.next(1000);
    // Some browsers stop their performance clock while the computer sleeps.
    if (sleep === 'computer') wall += 60000;
    else p.sleep(5000);
    finish(started);
    await tick();
    assert.equal(p.state.phase, 'offline');
    assert.equal(p.state.timer, timer);
    assert.equal(await p.command({ action: 'start' }), false);
    await p.next(1000);
    assert.equal(p.state.timer, started);
    assert.ok(p.calls.every(call => !call.body));
  }
});

test('a late load acknowledgement stays unconfirmed and is never repeated', async () => {
  let finish;
  const p = await panel(timer, new Promise(resolve => { finish = resolve; }), started);
  const loading = p.command({ action: 'load', id: 'morning' });
  p.sleep(30000);
  finish(started);
  assert.equal(await loading, false);
  assert.equal(p.state.phase, 'offline');
  await p.next(1000);
  assert.equal(p.state.code, 'unconfirmed');
  assert.deepEqual(p.calls.map(call => call.body?.action), [undefined, 'load', undefined]);
});

test('screen wake replaces a hung poll and bounds a stalled reconnect even if abort is ignored', async () => {
  const pending = new Promise(() => {});
  const p = await panel(timer, pending, pending, started);
  await p.next(1000);
  const refresh = p.resume();
  await tick();
  assert.ok(p.calls[1].signal.aborted);
  assert.equal(p.state.phase, 'connecting');
  assert.equal(await p.command({ action: 'start' }), false);
  await p.next(5000);
  await refresh;
  assert.ok(p.calls[2].signal.aborted);
  assert.equal(p.state.phase, 'offline');
  assert.equal(p.state.timer, timer);
  await p.next(1000);
  assert.equal(p.state.timer, started);
  assert.ok(p.calls.every(call => !call.body));
});

test('deselect carries the revision and reads the resulting idle state before unlocking', async () => {
  const idle = { revision: 'idle', now: timer.now, account: { role: 'admin' } };
  const p = await panel(started, { ok: true }, idle);
  assert.equal(await p.command({ action: 'deselect' }, started.revision), true);
  assert.equal(p.calls[1].path, '/api/deselect');
  assert.deepEqual(p.calls[1].body, { revision: 'second' });
  assert.equal(p.states.at(-2).busy, true);
  assert.equal(p.state.timer, idle);
  assert.equal(p.state.busy, false);
});

test('expiry clears private data and stops polling until the next sign-in', async () => {
  const p = await panel(timer, failure(401), started);
  await p.next(1000);
  assert.equal(p.state.phase, 'expired');
  assert.equal(p.state.timer, null);
  p.resume();
  p.retry();
  assert.equal(p.pending, 0);
  await p.start();
  assert.equal(p.state.timer, started);
});

test('certificate changes stop automatic retries until an explicit reconnect', async () => {
  const p = await panel(failure(502, 'certificate_changed'), timer);
  assert.equal(p.state.phase, 'offline');
  assert.equal(p.state.retrying, false);
  assert.equal(p.state.retryAt, null);
  p.resume();
  assert.equal(p.pending, 0);
  await p.retry();
  assert.equal(p.state.phase, 'online');
});

test('a malformed snapshot leaves the last good one frozen and controls locked', async () => {
  for (const invalid of [{ index: 3 }, { items: [null] }, { times: [{}, null] }, { remaining: null }, { account: null }]) {
    const p = await panel(timer, { ...timer, ...invalid });
    await p.next(1000);
    assert.equal(p.state.phase, 'offline');
    assert.equal(p.state.code, 'invalid_timer');
    assert.equal(p.state.timer, timer);
    assert.equal(await p.command({ action: 'start' }), false);
  }
});

test('a late reply after sign-out cannot restart polling or expire another session', async () => {
  let fail;
  const p = await panel(timer, new Promise((_, reject) => { fail = reject; }), started);
  await p.next(1000);
  p.stop();
  await tick();
  assert.equal(p.pending, 0);
  await p.start();
  fail(failure(401));
  await tick();
  assert.equal(p.state.phase, 'online');
  assert.equal(p.state.timer, started);
  p.stop();
  assert.equal(p.pending, 0);
});

test('a scheduled item can advance without a new revision, so send the index the operator saw', async t => {
  const { createConnection } = await import('../web/connection.mjs');
  const { createKiosk, setupToken } = require('./helpers/kiosk');
  let time = timer.now;
  const kiosk = createKiosk({ now: () => time });
  const items = [{ title: 'Welcome', seconds: 60 }, ...timer.items];
  kiosk.storage.set('host.timer.json', JSON.stringify({ items, order: items, index: 0,
    schedule: 'morning', times: [{ id: 'morning', startsAt: new Date(time).toISOString() }] }));
  const host = kiosk.boot(), phone = host.phone();
  const setup = await phone('auth/setup', { username: 'test', password: 'synthetic-admin', setupToken: setupToken(host) });
  assert.equal(setup.status, 200);
  let state;
  const connection = createConnection({
    onChange: next => { state = next; },
    async request(path, body) {
      const { status, data } = await phone(path, body);
      if (status !== 200) throw Object.assign(new Error(data.error), { status });
      return data;
    },
  });
  t.after(() => connection.stop());
  await connection.start();
  const first = state.timer;
  assert.equal(first.index, 0);
  time += 60000;
  assert.equal(await connection.command({ action: 'pause' }), false);
  assert.equal(state.timer.revision, first.revision);
  assert.equal(state.timer.index, 1);
  assert.equal(state.timer.schedule, 'morning');
  assert.match(state.message, /changed/);
  assert.equal(await connection.command({ action: 'pause' }, first.revision, first.index), false);
  assert.equal(state.timer.schedule, 'morning');
  assert.equal(await connection.command({ action: 'pause' }), true);
  assert.equal(state.timer.deadline, null);
  assert.equal(state.message, '');
});
