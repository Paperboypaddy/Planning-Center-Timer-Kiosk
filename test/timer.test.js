'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createKiosk } = require('./helpers/kiosk');
const { transition, scheduled } = require('../server/timer');

test('deadline, overtime, adjustments, reset and scheduled start', () => {
  const s = { items: [{ seconds: 10 }, { seconds: 25 }], index: 0, remaining: 10000,
    times: [{ startsAt: '2030-01-01T00:00:00Z' }] };
  const run = (action, now, args) => Object.assign(s, transition(s, { action, ...args }, now));
  run('start', 500);
  assert.equal(s.deadline, 10500);
  run('pause', 12500);
  assert.equal(s.remaining, -2000);
  run('adjust', 15000, { seconds:60 });
  run('start', 20000);
  assert.equal(s.deadline, 78000);
  run('jump', 21000, { index:1 });
  assert.equal(s.deadline, 46000);
  run('reset', 22500);
  assert.equal(s.deadline, null);
  assert.equal(s.remaining, 25000);
});

test('service start follows pre-roll, skips exclusions and untimed rows, then holds overtime', () => {
  const start = Date.parse('2030-01-01T00:00:00Z');
  const state = { times:[{ id:'a', startsAt:new Date(start).toISOString() }],
    order:[{pre:true,seconds:360},{seconds:10},{seconds:5,excluded:['a']},{seconds:0},{seconds:20},{seconds:0}] };
  Object.assign(state, transition(state, { action:'schedule', timeId:'a' }, start));
  assert.equal(scheduled(state,start-361000).deadline,start-360000);
  assert.equal(scheduled(state,start-1000).index,0);
  assert.equal(scheduled(state,start).index,1);
  assert.equal(scheduled(state,start+10000).index,3);
  assert.equal(scheduled(state,start+35000).remaining,-5000);
});

test('import, operate offline, reject stale commands and recover on restart', async t => {
  const mock = http.createServer((req, res) => {
    const attrs = req.url.includes('/items?') ? [
      { title:'Talk', sequence:2, length:900 }, { item_type:'header' },
      { title:'Welcome', sequence:1, length:60 }
    ] : [{ starts_at:'2030-01-01T00:00:00Z', time_type:'service' }];
    res.end(JSON.stringify({ data:attrs.map(attributes => ({ attributes })) }));
  }).listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => { mock.close(); mock.closeAllConnections(); });
  const fixture = createKiosk({ pcoBase: 'http://127.0.0.1:' + mock.address().port,
    config: { pco: { apiKey: 'test' }, services: [{ id:'a', name:'Morning', serviceTypeId:'11', serviceId:'12' }] } });
  let kiosk = fixture.boot();
  const post = (revision, action) => kiosk.local('timer', { action, revision, id:'a' });
  const initial = (await kiosk.local('timer')).data;
  const plan = (await post(initial.revision, 'load')).data;
  assert.deepEqual(plan.items, [{ title:'Welcome', seconds:60 }, { title:'Talk', seconds:900 }]);
  assert.equal(plan.times.length, 1);
  mock.close(); mock.closeAllConnections();
  const running = (await post(plan.revision, 'start')).data;
  assert.ok(running.deadline > Date.now());
  assert.equal((await post(plan.revision, 'pause')).status, 409);
  kiosk = fixture.boot();
  assert.equal((await kiosk.local('timer')).data.deadline, running.deadline);
});

test('manual end-item timing keeps the published deadline across early, on-time and late starts', () => {
  const start = Date.parse('2030-01-01T10:00:00Z');
  const order = [{ title: 'Pre-service', seconds: 60, pre: true },
    { title: 'Welcome', seconds: 180 }, { title: 'Excluded', seconds: 120, excluded: ['morning'] },
    { title: 'Talk', seconds: 300 }, { title: 'Untimed', seconds: 0 },
    { title: 'Closing', seconds: 60 }];
  for (const offset of [-120000, 0, 120000, 240000]) {
    const now = start + offset;
    let state = { order, items: order, index: 1, remaining: 180000, deadline: null,
      itemElapsedMs: 0, times: [{ id: 'morning', startsAt: new Date(start).toISOString() }] };
    state = { ...state, ...transition(state, { action: 'timingMode', mode: 'schedule', timeId: 'morning' }, now) };
    assert.equal(state.items.length, 5);
    assert.equal(state.index, 1);
    assert.equal(state.remaining, 180000 - offset);
    state = { ...state, ...transition(state, { action: 'start' }, now) };
    assert.equal(state.deadline, start + 180000);
    // Even when a deadline passes, manual mode keeps the current item.
    assert.equal(scheduled(state, start + 600000).index, 1);
    const nextAt = start + 240000;
    state = { ...state, ...transition(state, { action: 'jump', index: 2 }, nextAt) };
    assert.equal(state.deadline, start + 480000);
    assert.equal(state.deadline - nextAt, 240000);
    state = { ...state, ...transition(state, { action: 'jump', index: 4 }, start + 500000) };
    assert.equal(state.deadline, start + 540000);
    assert.equal(transition(state, { action: 'adjust', seconds: 60 }, nextAt), null);
    assert.equal(transition(state, { action: 'duration', seconds: 120 }, nextAt), null);
  }
});

test('pause, resume, reset, mode switching and backward navigation preserve timing semantics', () => {
  const start = Date.parse('2030-01-01T10:00:00Z');
  const items = [{ seconds: 180 }, { seconds: 300 }];
  let state = { order: items, items, index: 0, remaining: 180000, deadline: null, itemElapsedMs: 0,
    times: [{ id: 'morning', startsAt: new Date(start).toISOString() }] };
  const apply = (action, now, fields = {}) =>
    state = { ...state, ...transition(state, { action, ...fields }, now) };
  apply('timingMode', start + 120000, { mode: 'schedule', timeId: 'morning' });
  apply('start', start + 120000);
  apply('pause', start + 150000);
  assert.equal(state.remaining, 30000);
  assert.equal(state.deadline, null);
  apply('start', start + 210000);
  assert.equal(state.deadline, start + 180000);
  apply('timingMode', start + 220000, { mode: 'duration' });
  // 40 seconds of actual running time, excluding the 60-second pause.
  assert.equal(state.remaining, 140000);
  assert.equal(state.deadline, start + 360000);
  apply('jump', start + 230000, { index: 1 });
  assert.equal(state.deadline, start + 530000);
  apply('timingMode', start + 240000, { mode: 'schedule', timeId: 'morning' });
  assert.equal(state.deadline, start + 480000);
  apply('jump', start + 250000, { index: 0 });
  assert.equal(state.deadline, start + 180000);
  apply('reset', start + 260000);
  assert.equal(state.deadline, null);
  assert.equal(state.remaining, -80000);
  assert.equal(transition(state, { action: 'timingMode', mode: 'schedule', timeId: 'invalid' }, start), null);
});

test('automatic follow rejects a time with no timed rows even when another clock is active', () => {
  const now = Date.parse('2030-01-01T10:00:00Z');
  const order = [{ seconds: 60, excluded: ['evening'] }, { seconds: 0 }];
  const times = [{ id: 'morning', startsAt: '2030-01-01T10:00:00Z' },
    { id: 'evening', startsAt: '2030-01-01T18:00:00Z' }];
  const state = { order, items: order, times, index: 0 };
  for (const action of ['timingMode', 'schedule']) {
    const change = transition(state, { action, mode: 'schedule', timeId: 'morning' }, now);
    const view = scheduled({ ...state, ...change }, now);
    assert.equal(view.starts[0], now);
    assert.equal(transition(view, { action: 'schedule', timeId: 'evening' }, now), null);
  }
});

test('taking manual control before the first item preserves the running or paused countdown', () => {
  const now = Date.parse('2030-01-01T10:00:00Z');
  const order = [{ seconds: 30, pre: true }, { seconds: 180 }];
  const view = scheduled({ order, schedule: 'a', planTimeId: 'a',
    times: [{ id: 'a', startsAt: '2030-01-01T10:01:00Z' }] }, now);
  const manual = { action: 'timingMode', mode: 'duration' };
  const running = transition(view, manual, now);
  assert.equal(running.schedule, null);
  assert.equal(running.index, -1);
  assert.equal(running.deadline, now + 30000);
  const paused = { ...view, ...transition(view, { action: 'pause' }, now), schedule: null };
  const frozen = transition(paused, manual, now + 5000);
  assert.equal(frozen.deadline, null);
  assert.equal(frozen.remaining, 30000);
});

test('reselecting Full item length keeps explicit duration changes', () => {
  const state = { items: [{ seconds: 60 }], timingMode: 'duration', index: 0, itemElapsedMs: 0, deadline: null };
  const manual = { action: 'timingMode', mode: 'duration' };
  const custom = { ...state, ...transition(state, { action: 'duration', seconds: 30 }, 0) };
  assert.equal(transition(custom, manual, 5000).remaining, 30000);
  const running = { ...custom, ...transition(custom, { action: 'start' }, 5000) };
  const adjusted = { ...running, ...transition(running, { action: 'adjust', seconds: 10 }, 6000) };
  assert.equal(transition(adjusted, manual, 7000).deadline, 45000);
});
