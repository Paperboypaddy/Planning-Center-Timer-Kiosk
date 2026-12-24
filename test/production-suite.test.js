'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');
const { transition, scheduled, variance } = require('../server/timer');
const journal = require('../server/timer-history');

function client(base, lan = true) {
  let cookie;
  return async (route, method = 'GET', body) => {
    const headers = { 'Content-Type': 'application/json' };
    if (lan) headers['X-Forwarded-For'] = '192.0.2.22';
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + '/api/' + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const text = await response.text();
    return { status: response.status, data: text.startsWith('{') ? JSON.parse(text) : text };
  };
}

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'production-suite-'));
  const configPath = path.join(dir, 'config.json');
  const config = loadConfig(configPath);
  config.services = [{ id: 'morning', name: 'Morning service', serviceId: '12', serviceTypeId: '11' }];
  config.pco.apiKey = 'synthetic';
  const future = new Date(Date.now() + 3600000).toISOString();
  let itemLength = 60;
  const pco = http.createServer((req, res) => {
    const attrs = req.url.includes('/items?') ? [
      { title:'Welcome', sequence:1, length:itemLength }, { title:'Talk', sequence:2, length:300 },
    ] : [{ starts_at: future, time_type:'service' }];
    res.end(JSON.stringify({ data:attrs.map((attributes,i) => ({ id:String(i+1), attributes })) }));
  }).listen(0, '127.0.0.1');
  await once(pco, 'listening');
  const previousBase = process.env.KIOSK_PCO_API_BASE;
  const previousCert = process.env.KIOSK_CERT;
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + pco.address().port;
  process.env.KIOSK_CERT = path.join(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  const servers = [];
  t.after(async () => {
    for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    pco.closeAllConnections(); await new Promise(resolve => pco.close(resolve));
    if (previousBase === undefined) delete process.env.KIOSK_PCO_API_BASE; else process.env.KIOSK_PCO_API_BASE = previousBase;
    if (previousCert === undefined) delete process.env.KIOSK_CERT; else process.env.KIOSK_CERT = previousCert;
    fs.rmSync(dir, { recursive:true, force:true });
  });
  async function boot(source = config) {
    const { app } = createApp({ config:source, configPath });
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await once(server,'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    return { base, admin:client(base), operator:client(base), viewer:client(base), local:client(base,false) };
  }
  return { boot, changePlan: seconds => { itemLength = seconds; }, configPath };
}

test('server enforces account roles, revokes changed roles and attributes timer operations', async t => {
  const f = await fixture(t);
  const { admin, operator, viewer, local } = await f.boot();
  const setupToken = new URL((await local('display')).data.locator).searchParams.get('setupToken');
  assert.equal((await admin('auth/setup','POST',{ setupToken, username:'admin', password:'synthetic-admin' })).status,200);
  for (const role of ['operator','viewer']) assert.equal((await admin('operators','POST',{ username:role, password:'synthetic-'+role, role })).status,200);
  const accounts = await admin('operators');
  assert.equal(accounts.data.accounts.length,3);
  assert.ok(accounts.data.accounts.every(account => !('passwordHash' in account)));
  assert.equal((await operator('auth/login','POST',{ username:'operator',password:'synthetic-operator' })).data.account.role,'operator');
  assert.equal((await viewer('auth/login','POST',{ username:'viewer',password:'synthetic-viewer' })).data.account.role,'viewer');
  for (const client of [operator, viewer]) {
    for (const path of ['pco/oauth/start', 'pco/oauth/finish', 'pco/oauth/disconnect', 'wifi/handover']) {
      assert.equal((await client(path, 'POST', {})).status, 403);
    }
  }
  const initial = (await viewer('timer')).data;
  assert.equal(initial.account.role,'viewer');
  assert.equal((await viewer('timer','POST',{ action:'load', id:'morning', revision:initial.revision })).status,403);
  assert.equal((await viewer('pco/import','POST',{ planIds:['12'] })).status,403);
  assert.equal((await operator('operators','POST',{ username:'new',password:'synthetic-new',role:'admin' })).status,403);
  assert.equal((await operator('settings','PUT',{ tvAutoOn:true })).status,403);
  assert.equal((await operator('timer','POST',{ action:'load',id:'morning',revision:initial.revision })).status,200);
  const loaded = (await viewer('timer')).data;
  assert.equal(loaded.lastAction.actor.username,'operator');
  assert.equal(loaded.lastAction.action,'load');
  assert.ok(Number.isFinite(loaded.lastAction.at));
  assert.equal((await viewer('timer/events')).data.events[0].actor.role,'operator');
  assert.equal((await admin('operators','POST',{username:'operator',role:'viewer'})).status,200);
  assert.equal((await operator('timer')).status,401);
  assert.equal((await operator('auth/login','POST',{username:'operator',password:'synthetic-operator'})).data.account.role,'viewer');
  assert.equal((await operator('timer','POST',{action:'start',revision:loaded.revision})).status,403);
  assert.equal((await local('timer')).data.account.role,'admin');
});

test('live exact duration, hold, cue, undo, stale plan protection and durable history', async t => {
  const f = await fixture(t);
  const first = await f.boot();
  const local = first.local;
  const initial = (await local('timer')).data;
  const preview = (await local('timer/plan','POST',{id:'morning'})).data;
  assert.equal(preview.items.length,2);
  assert.equal(preview.changed,false);
  f.changePlan(75);
  assert.equal((await local('timer','POST',{action:'load',id:'morning',revision:initial.revision,planHash:preview.planHash})).data.code,'plan_changed');
  const updated = (await local('timer/plan','POST',{id:'morning'})).data;
  let state = (await local('timer','POST',{action:'load',id:'morning',revision:initial.revision,planHash:updated.planHash})).data;
  assert.equal(state.items[0].seconds,75);
  assert.ok(Number.isFinite(state.variance.varianceMs));
  async function command(action,args = {}) {
    const result = await local('timer','POST',{ action,revision:state.revision,indexAtClick:state.index,...args });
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
  assert.equal((await local('timer','POST',{action:'start',revision:state.revision})).data.code,'held');
  assert.equal((await local('deselect','POST',{})).data.code,'held');
  await command('cue',{text:'Stand by for next item'});
  assert.equal(state.cue.text,'Stand by for next item');
  await command('clearCue');
  assert.equal(state.cue,null);
  await command('releaseHold');
  assert.equal(state.hold,null);
  assert.equal(state.deadline,null);
  f.changePlan(95);
  const changed = (await local('timer/plan/check','POST',{id:'morning'})).data;
  assert.equal(changed.changed,true);
  assert.equal((await local('deselect','POST',{})).status,200);
  const { runs } = (await local('timer/history')).data;
  assert.equal(runs.length,1);
  assert.equal(runs[0].plannedSeconds,375);
  assert.ok(runs[0].actualMs > 0);
  const restarted = await f.boot(loadConfig(f.configPath));
  const history = (await restarted.local('timer/history')).data;
  assert.deepEqual(history.runs,runs);
  const events = (await restarted.local('timer/events')).data.events;
  assert.equal(events[0].action,'deselect');
  assert.ok(events.some(event => event.action === 'hold'));
  assert.equal((await restarted.local('timer/history/summary')).data.count,1);
  assert.equal((await restarted.local('auth/setup','POST',{ username:'admin', password:'synthetic-admin' })).status,200);
  const qr = (await restarted.local('display')).data;
  const locator = new URL(qr.locator);
  assert.equal(locator.protocol,'servicetimer:');
  assert.equal(locator.hostname,'pair');
  assert.equal(Buffer.from(locator.searchParams.get('id'),'base64').length,32);
  assert.ok(locator.searchParams.getAll('address').length);
  assert.equal(qr.view.screen,'signin');
  assert.equal((await restarted.viewer('display')).status,401);
  // During a service the code appears only when a controller asks for it.
  const idle = (await restarted.local('timer')).data;
  assert.equal((await restarted.local('timer','POST',{action:'load',id:'morning',revision:idle.revision})).status,200);
  assert.equal((await restarted.local('display')).data.locator,null);
  assert.equal((await restarted.local('pairing/showqr','POST',{})).status,200);
  const shown = (await restarted.local('display')).data;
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
  let { local } = await f.boot();
  let state = (await local('timer')).data;
  async function command(action, args = {}) {
    const result = await local('timer', 'POST', {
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
  assert.equal((await local('timer', 'POST', { revision: state.revision, action: 'duration', seconds: 30 })).status, 409);
  ({ local } = await f.boot(loadConfig(f.configPath)));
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
