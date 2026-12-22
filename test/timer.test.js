'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once, EventEmitter } = require('node:events');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');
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
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'timer-'));
  const configPath = path.join(dir, 'config.json');
  const config = loadConfig(configPath);
  config.services = [{ id:'a', name:'Morning', serviceTypeId:'11', serviceId:'12' }];
  config.pco.apiKey = 'test';
  const mock = http.createServer((req, res) => {
    const attrs = req.url.includes('/items?') ? [
      { title:'Talk', sequence:2, length:900 }, { item_type:'header' },
      { title:'Welcome', sequence:1, length:60 }
    ] : [{ starts_at:'2030-01-01T00:00:00Z', time_type:'service' }];
    res.end(JSON.stringify({ data:attrs.map(attributes => ({ attributes })) }));
  }).listen(0, '127.0.0.1');
  await once(mock, 'listening');
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + mock.address().port;
  t.after(() => {
    delete process.env.KIOSK_PCO_API_BASE;
    mock.close();
    fs.rmSync(dir, { recursive:true });
  });
  let tv, url;
  async function boot() {
    const kiosk = new EventEmitter();
    kiosk.navigate = async dest => { tv = dest; };
    const { app } = createApp({ config, kiosk, configPath });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.close(); });
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port + '/api/timer';
    kiosk.emit('connect');
  }
  await boot();
  const post = (revision, action) => fetch(url, { method:'POST', headers:{ 'Content-Type':'application/json' },
    body: JSON.stringify({ action, revision, id:'a' }) });
  const initial = await (await fetch(url)).json();
  const plan = await (await post(initial.revision, 'load')).json();
  assert.deepEqual(plan.items, [{ title:'Welcome', seconds:60 }, { title:'Talk', seconds:900 }]);
  assert.equal(plan.times.length, 1);
  mock.close();
  const running = await (await post(plan.revision, 'start')).json();
  assert.ok(running.deadline > Date.now());
  assert.equal((await post(plan.revision, 'pause')).status, 409);
  tv = null;
  await boot();
  assert.match(tv, /timer\.html\?tv&v=2$/);
  assert.equal((await (await fetch(url)).json()).deadline, running.deadline);
});
