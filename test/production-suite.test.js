'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createKiosk, setupToken } = require('./helpers/kiosk');
const { transition, scheduled, variance } = require('../server/timer');
const journal = require('../server/timer-history');

async function fixture(t) {
  const future = new Date(Date.now() + 3600000).toISOString();
  let itemLength = 60;
  const pco = http.createServer((req, res) => {
    const attrs = req.url.includes('/items?') ? [
      { title:'Welcome', sequence:1, length:itemLength }, { title:'Talk', sequence:2, length:300 },
    ] : [{ starts_at: future, time_type:'service' }];
    res.end(JSON.stringify({ data:attrs.map((attributes,i) => ({ id:String(i+1), attributes })) }));
  }).listen(0, '127.0.0.1');
  await once(pco, 'listening');
  t.after(() => { pco.close(); pco.closeAllConnections(); });
  const kiosk = createKiosk({ pcoBase: 'http://127.0.0.1:' + pco.address().port, config: { pco: { apiKey: 'synthetic' },
    services: [{ id: 'morning', name: 'Morning service', serviceId: '12', serviceTypeId: '11' },
      { id: 'evening', name: 'Evening service', serviceId: '13', serviceTypeId: '11' }] } });
  function boot() {
    const host = kiosk.boot();
    return { host, display: host.display, local: host.local, admin: host.phone(), operator: host.phone(), viewer: host.phone() };
  }
  return { boot, changePlan: seconds => { itemLength = seconds; } };
}

test('server enforces account roles, revokes changed roles and attributes timer operations', async t => {
  const f = await fixture(t);
  const { host, admin, operator, viewer, local } = f.boot();
  assert.equal((await admin('auth/setup', { setupToken: setupToken(host), username:'admin', password:'synthetic-admin' })).status,200);
  for (const role of ['operator','viewer']) assert.equal((await admin('operators', { username:role, password:'synthetic-'+role, role })).status,200);
  const accounts = await admin('operators');
  assert.equal(accounts.data.accounts.length,3);
  assert.ok(accounts.data.accounts.every(account => !('passwordHash' in account)));
  assert.equal((await operator('auth/login', { username:'operator',password:'synthetic-operator' })).data.account.role,'operator');
  assert.equal((await viewer('auth/login', { username:'viewer',password:'synthetic-viewer' })).data.account.role,'viewer');
  for (const client of [operator, viewer]) {
    for (const path of ['pco/oauth/start', 'pco/oauth/finish', 'pco/oauth/disconnect', 'wifi/connect', 'network/join']) {
      assert.equal((await client(path, {})).status, 403);
    }
  }
  const initial = (await viewer('timer')).data;
  assert.equal(initial.account.role,'viewer');
  assert.equal((await viewer('timer', { action:'load', id:'morning', revision:initial.revision })).status,403);
  assert.equal((await viewer('pco/import', { planIds:['12'] })).status,403);
  assert.equal((await operator('operators', { username:'new',password:'synthetic-new',role:'admin' })).status,403);
  assert.equal((await operator('settings', { tvAutoOn:true })).status,403);
  assert.equal((await operator('timer', { action:'load',id:'morning',revision:initial.revision })).status,200);
  const loaded = (await viewer('timer')).data;
  assert.equal(loaded.lastAction.actor.username,'operator');
  assert.equal(loaded.lastAction.action,'load');
  assert.ok(Number.isFinite(loaded.lastAction.at));
  assert.equal((await viewer('timer/events')).data.events[0].actor.role,'operator');
  assert.equal((await admin('operators', {username:'operator',role:'viewer'})).status,200);
  assert.equal((await operator('timer')).status,401);
  assert.equal((await operator('auth/login', {username:'operator',password:'synthetic-operator'})).data.account.role,'viewer');
  assert.equal((await operator('timer', {action:'start',revision:loaded.revision})).status,403);
  assert.equal((await local('timer')).data.account.role,'admin');
});

test('viewers see the loaded plan and history, operators can preview other services and show the QR', async t => {
  const { host, local, viewer, operator } = (await fixture(t)).boot();
  await local('auth/setup', { username: 'owner', password: 'synthetic-owner' });
  for (const [role, phone] of [['viewer', viewer], ['operator', operator]]) {
    const account = { username: role, role, password: 'synthetic-password' };
    assert.equal((await local('operators', account)).status, 200);
    assert.equal((await phone('auth/login', account)).status, 200);
    for (const route of ['operators', 'displays', 'network', 'wifi/status', 'update/progress']) {
      assert.equal((await phone(route)).status, 403, route);
    }
    for (const route of ['operators/remove', 'displays/enroll', 'displays/revoke', 'services/remove']) {
      assert.equal((await phone(route, {})).status, 403, route);
    }
    assert.equal((await phone('pco/oauth', undefined, { method: 'DELETE' })).status, 403);
  }
  assert.deepEqual((await viewer('state')).data.services, []);
  assert.equal((await operator('state')).data.services.length, 2);
  assert.equal((await operator('pco/status')).status, 200);
  const revision = (await operator('timer')).data.revision;
  assert.equal((await operator('timer', { action: 'load', id: 'morning', revision })).status, 200);
  assert.equal((await viewer('timer')).data.items[0].title, 'Welcome');
  for (const route of ['timer/events', 'timer/history', 'timer/history/summary']) {
    assert.equal((await viewer(route)).status, 200, route);
  }
  assert.equal((await host.phone()('pairing/showqr', {})).status, 401);
  assert.equal((await viewer('pairing/showqr', {})).status, 403);
  assert.equal(host.display().locator, null);
  assert.equal((await operator('pairing/showqr', {})).status, 200);
  assert.ok(host.display().locator);
  const state = (await viewer('state')).data;
  assert.deepEqual(state.services.map(service => service.id), ['morning']);
  assert.equal(state.reboot, undefined);
  for (const route of ['timer/plan', 'timer/plan/check']) {
    assert.equal((await viewer(route + '?id=evening')).status, 403);
    assert.equal((await viewer(route, { id: 'evening' })).status, 403);
    assert.equal((await operator(route + '?id=evening')).status, 200);
  }
  for (const route of ['pco/status', 'pco/plans', 'tv/status']) assert.equal((await viewer(route)).status, 403, route);
});

test('removing a service respects holds, ends only its own run and keeps history after restart', async t => {
  const f = await fixture(t);
  const { local, display, admin, host } = f.boot();
  await admin('auth/setup', { username: 'owner', password: 'synthetic-owner', setupToken: setupToken(host) });
  const remove = id => admin('services/remove', { id });
  const command = async action => {
    const { revision } = (await admin('timer')).data;
    const reply = await admin('timer', { action, revision, id: 'morning' });
    assert.equal(reply.status, 200);
    return reply.data;
  };
  await command('load');
  const held = await command('hold');
  assert.equal((await remove('missing')).status, 404);
  const refused = await remove('morning');
  assert.deepEqual([refused.status, refused.data.code], [409, 'held']);
  assert.equal((await remove('evening')).status, 200);
  assert.equal((await local('timer')).data.revision, held.revision);
  assert.equal(display().hold, true);
  await command('releaseHold');
  assert.equal((await remove('morning')).status, 200);
  assert.equal((await remove('morning')).status, 404);
  assert.equal(display().active, false);
  const restarted = f.boot();
  const state = (await restarted.local('state')).data;
  assert.deepEqual(state.services, []);
  assert.equal(state.activeServiceId, null);
  const history = (await restarted.local('timer/history')).data;
  assert.equal(history.active, null);
  assert.deepEqual(history.runs.map(run => run.reason), ['deleted']);
  const event = (await restarted.local('timer/events')).data.events[0];
  assert.deepEqual([event.action, event.serviceId, event.actor.username], ['deleted', 'morning', 'owner']);
});

test('live exact duration, hold, cue, undo, stale plan protection and durable history', async t => {
  const f = await fixture(t);
  const first = f.boot();
  const local = first.local;
  const initial = (await local('timer')).data;
  const preview = (await local('timer/plan', {id:'morning'})).data;
  assert.equal(preview.items.length,2);
  assert.equal(preview.changed,false);
  f.changePlan(75);
  assert.equal((await local('timer', {action:'load',id:'morning',revision:initial.revision,planHash:preview.planHash})).data.code,'plan_changed');
  const updated = (await local('timer/plan', {id:'morning'})).data;
  let state = (await local('timer', {action:'load',id:'morning',revision:initial.revision,planHash:updated.planHash})).data;
  assert.equal(state.items[0].seconds,75);
  assert.ok(Number.isFinite(state.variance.varianceMs));
  async function command(action,args = {}) {
    const result = await local('timer', { action,revision:state.revision,indexAtClick:state.index,...args });
    assert.equal(result.status,200,JSON.stringify(result.data));
    state = result.data;
  }
  await command('duration',{seconds:37});
  assert.equal(state.remaining,37000);
  await command('adjust',{seconds:-7});
  assert.equal(state.remaining,30000);
  await command('undo');
  assert.equal(state.remaining,37000);
  assert.equal(state.canUndo,false);
  await command('start');
  await new Promise(resolve => setTimeout(resolve,30));
  await command('hold');
  assert.ok(state.hold);
  assert.equal(state.deadline,null);
  assert.equal((await local('timer', {action:'start',revision:state.revision})).data.code,'held');
  assert.equal((await local('deselect', {})).data.code,'held');
  await command('cue',{text:'Stand by for next item'});
  assert.equal(state.cue.text,'Stand by for next item');
  await command('clearCue');
  assert.equal(state.cue,null);
  await command('releaseHold');
  assert.equal(state.hold,null);
  assert.equal(state.deadline,null);
  f.changePlan(95);
  const changed = (await local('timer/plan/check', {id:'morning'})).data;
  assert.equal(changed.changed,true);
  assert.equal((await local('deselect', {})).status,200);
  const { runs } = (await local('timer/history')).data;
  assert.equal(runs.length,1);
  assert.equal(runs[0].plannedSeconds,375);
  assert.ok(runs[0].actualMs > 0);
  const restarted = f.boot();
  const history = (await restarted.local('timer/history')).data;
  assert.deepEqual(history.runs,runs);
  const events = (await restarted.local('timer/events')).data.events;
  assert.equal(events[0].action,'deselect');
  assert.ok(events.some(event => event.action === 'hold'));
  assert.equal((await restarted.local('timer/history/summary')).data.count,1);
  assert.equal((await restarted.local('auth/setup', { username:'admin', password:'synthetic-admin' })).status,200);
  const qr = restarted.display();
  const locator = new URL(qr.locator);
  assert.equal(locator.protocol,'servicetimer:');
  assert.equal(locator.hostname,'pair');
  assert.equal(Buffer.from(locator.searchParams.get('id'),'base64').length,32);
  assert.ok(locator.searchParams.getAll('address').length);
  assert.equal(qr.view.screen,'signin');
  assert.equal((await restarted.viewer('display')).status,404);
  // During a service the code appears only when a controller asks for it.
  const idle = (await restarted.local('timer')).data;
  assert.equal((await restarted.local('timer', {action:'load',id:'morning',revision:idle.revision})).status,200);
  assert.equal(restarted.display().locator,null);
  assert.equal((await restarted.local('pairing/showqr', {})).status,200);
  const shown = restarted.display();
  assert.equal(shown.locator,qr.locator);
  assert.equal(shown.view.screen,'timer');
  assert.equal(shown.view.qr,'small');
});

test('authoritative timing accrues manual and automatic segments past the expected finish', () => {
  const start = Date.parse('2030-01-01T00:00:00Z');
  const order = [{title:'Prep',seconds:15,pre:true},{title:'Welcome',seconds:30},{title:'Talk',seconds:45}];
  const state = { id:'x', name:'Service',order,items:order,index:0,remaining:15000,deadline:null,
    times:[{ id:'s', startsAt:new Date(start).toISOString() }],planTimeId:'s' };
  const scheduledState = {...state, ...transition(state,{action:'schedule',timeId:'s'},start-15000)};
  const run = journal.makeRun(state,start-15000);
  const measured = journal.accrue(run, scheduledState, start+30000+45000+5000, scheduled);
  assert.deepEqual(measured.items.map(item=>item.actualMs),[15000,30000,50000]);
  const report = journal.report(measured,scheduledState,start+80000,'end');
  assert.equal(report.varianceMs,5000);
  assert.equal(variance(scheduledState,start+80000).varianceMs,5000);
});

test('countdown mode survives restart, hold, manual navigation and replacement', async t => {
  const f = await fixture(t);
  let { local } = f.boot();
  let state = (await local('timer')).data;
  async function command(action, args = {}) {
    const result = await local('timer', {
      action, revision: state.revision, indexAtClick: state.index, ...args
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    state = result.data;
  }
  await command('load', { id: 'morning' });
  const time = state.times[0];
  const anchor = Date.parse(time.startsAt);
  assert.equal(state.timingMode, 'duration');
  assert.equal(state.capabilities.timingModes, 1);
  await command('timingMode', { mode: 'schedule', timeId: time.id });
  await command('start');
  assert.equal(state.deadline, anchor + 60000);
  await command('jump', { index: 1 });
  assert.equal(state.deadline, anchor + 360000);
  assert.equal((await local('timer', { revision: state.revision, action: 'duration', seconds: 30 })).status, 409);
  ({ local } = f.boot());
  state = (await local('timer')).data;
  assert.equal(state.timingMode, 'schedule');
  assert.equal(state.deadline, anchor + 360000);
  await command('hold');
  assert.equal(state.deadline, null);
  await command('releaseHold');
  assert.equal(state.deadline, null);
  await command('start');
  assert.equal(state.deadline, anchor + 360000);
  await command('timingMode', { mode: 'duration' });
  assert.equal(state.timingMode, 'duration');
  await command('jump', { index: 0 });
  assert.ok(state.deadline - state.now <= 60000);
  await command('timingMode', { mode: 'schedule', timeId: time.id });
  await command('load', { id: 'morning' });
  assert.equal(state.timingMode, 'schedule');
  assert.equal(state.deadline, null);
  await command('schedule', { timeId: time.id });
  assert.equal(state.schedule, time.id);
  assert.equal(state.timingMode, 'schedule');
});
