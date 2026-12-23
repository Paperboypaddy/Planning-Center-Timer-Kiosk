'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

// Exercise the exact bundled JavaScript evaluated by the TV runtime. The
// bridge below simulates OS-backed storage and HTTPS with fixture data only.
test('portable TV runtime: QR, admin, OAuth, plan, timer and restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-host-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundleFile = path.join(dir, 'host.js');
  execFileSync(process.execPath, [path.join(__dirname, '../tv-host/build.js'), bundleFile]);
  const bundle = fs.readFileSync(bundleFile, 'utf8');
  const storage = new Map();
  const calls = [];
  const response = (data) => ({ status: 200, body: JSON.stringify(data), headers: {} });
  function call(method, raw) {
    const args = JSON.parse(raw);
    let value;
    switch (method) {
      case 'qaPco': value = false; break;
      case 'read': value = storage.get(args.name) || null; break;
      case 'save': storage.set(args.name, args.value); break;
      case 'remove': storage.delete(args.name); break;
      case 'exists': value = storage.has(args.name); break;
      case 'readText': value = storage.get(args.name); break;
      case 'writeText': storage.set(args.name, args.text); break;
      case 'rename': storage.set(args.to, storage.get(args.from)); storage.delete(args.from); break;
      case 'randomBytes': value = [...crypto.randomBytes(args.count)]; break;
      case 'randomToken': value = crypto.randomBytes(32).toString('base64url'); break;
      case 'challenge': value = crypto.createHash('sha256').update(args.text).digest('base64url'); break;
      case 'sha256Hex': value = crypto.createHash('sha256').update(args.text).digest('hex'); break;
      case 'equal': value = args.a === args.b; break;
      case 'uuid': value = crypto.randomUUID(); break;
      case 'fingerprint': value = crypto.createHash('sha256').update('synthetic').digest('base64'); break;
      case 'symbols': value = '🍎 🍌 🍇 🍉 🍍'; break;
      case 'http': {
        const url = new URL(args.url);
        assert.equal(url.host, 'api.planningcenteronline.com');
        calls.push(url.pathname);
        if (url.pathname === '/oauth/token') {
          const form = new URLSearchParams(args.body);
          assert.equal(form.has('client_secret'), false);
          assert.equal(form.get('code'), 'synthetic-code');
          assert.ok(form.get('code_verifier'));
          value = response({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 7200 });
        } else if (url.pathname === '/services/v2') value = response({ data: { id:'1', attributes:{ name:'Synthetic church' } } });
        else if (url.pathname.endsWith('/folders')) value = response({ data: [] });
        else if (url.pathname.endsWith('/service_types')) value = response({ data: [{ id:'1', attributes:{ name:'Sunday' } }] });
        else if (url.pathname.endsWith('/plans')) value = response({ data: [{ id:'12', attributes:{ title:'Service', short_dates:'Dec 24' } }] });
        else if (url.pathname.endsWith('/items')) value = response({ data: [{ id:'1', attributes:{ title:'Welcome', sequence:1, length:60 } }, { id:'2', attributes:{ title:'Message', sequence:2, length:300 } }] });
        else if (url.pathname.endsWith('/plan_times')) value = response({ data: [{ id:'1', attributes:{ starts_at:new Date().toISOString(), time_type:'service' } }] });
        else throw new Error('Unexpected synthetic URL');
        if (!url.pathname.startsWith('/oauth/')) assert.equal(args.headers.Authorization, 'Bearer fixture-access');
        break;
      }
      default: throw new Error(`Missing test operation ${method}`);
    }
    return JSON.stringify({ ok: true, value: value ?? null });
  }
  function boot(demo = false) {
    const demoCall = (method, raw) => {
      assert.ok(!['http','read','save','remove','exists','readText','writeText','rename'].includes(method), `Demo attempted platform access: ${method}`);
      return call(method, raw);
    };
    const context = vm.createContext({ TVNative: { call: demo ? demoCall : call }, TVNativeDemo: demo, setTimeout, clearTimeout });
    vm.runInContext(bundle, context);
    return context;
  }
  let ctx = boot();
  const display = () => JSON.parse(ctx.serviceTimerDisplay(JSON.stringify(['https://tv.local:8443'])));
  let cookie;
  async function request(method, name, body) {
    const raw = JSON.stringify({ method, path: `/api/${name}`, headers: { 'content-type': 'application/json', ...(cookie && { cookie }) }, body, peer:'fixture-phone' });
    return JSON.parse(await ctx.serviceTimerDispatch(raw));
  }
  const qr = new URL(display().locator);
  const token = qr.searchParams.get('setupToken');
  assert.equal(display().setupRequired, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  const admin = await request('POST', 'auth/setup', { username:'owner', password:'synthetic-password', setupToken: token });
  assert.equal(admin.status, 200, JSON.stringify(admin));
  cookie = admin.headers['Set-Cookie'].split(';')[0];
  assert.equal(display().setupRequired, false);
  const started = await request('POST', 'pco/oauth/start', {});
  const state = new URL(started.body.url).searchParams.get('state');
  assert.equal((await request('POST', 'pco/oauth/finish', { code:'synthetic-code', state })).body.connected, true);
  assert.equal(display().organization, 'Synthetic church');
  assert.equal((await request('GET', 'pco/status')).body.connected, true);
  assert.equal((await request('GET', 'pco/plans')).body.groups[0].serviceTypes[0].plans[0].id, '12');
  const imported = (await request('POST', 'pco/import', { planIds:['12'] })).body.created[0];
  let current = (await request('GET', 'timer')).body;
  async function command(action, extra = {}) {
    const result = await request('POST', 'timer', { action, revision:current.revision, indexAtClick:current.index, ...extra });
    assert.equal(result.status, 200, JSON.stringify(result));
    current = result.body;
  }
  await command('load', { id:imported.id });
  await command('start');
  assert.equal(display().title, 'Welcome');
  assert.equal(display().deadline, current.deadline);
  await command('jump', { index:1 });
  await command('hold');
  await command('cue', { text:'Stand by' });
  assert.equal(display().title, 'Message');
  assert.equal(display().hold, true);
  assert.equal(display().cue, 'Stand by');
  ctx = boot();
  assert.equal(display().hold, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  assert.ok(storage.get('host.oauth').refreshToken);
  assert.equal(JSON.stringify(storage.get('host.config')).includes('fixture-refresh'), false);
  assert.ok(calls.includes('/oauth/token'));
  // Production demo can be paired, controlled locally or remotely, and never
  // reads/writes the existing live host or sends a Planning Center request.
  const savedLive = JSON.stringify([...storage]);
  const previousCalls = calls.length;
  ctx = boot(true);
  cookie = undefined;
  const local = async action => JSON.parse(await ctx.serviceTimerDemoAction(action));
  assert.equal((await local('load')).status, 200);
  assert.equal(display().title, 'Welcome');
  assert.equal((await local('toggle')).status, 200);
  assert.ok(display().deadline);
  const demoToken = new URL(display().locator).searchParams.get('setupToken');
  assert.equal((await request('GET', 'timer')).status, 401);
  const demoAdmin = await request('POST', 'auth/setup', { username:'reviewer', password:'sample-only-password', setupToken: demoToken });
  assert.equal(demoAdmin.status, 200);
  cookie = demoAdmin.headers['Set-Cookie'].split(';')[0];
  const stateInfo = await request('GET', 'state');
  assert.equal(stateInfo.body.capabilities.demoHost, 1);
  assert.equal(stateInfo.body.capabilities.pcoOAuth, 0);
  assert.equal((await request('POST', 'pco/oauth/start', {})).status, 409);
  assert.equal((await request('POST', 'pco/oauth/finish', {})).status, 409);
  const samples = await request('GET', 'pco/plans');
  assert.equal(samples.body.groups[0].serviceTypes[0].plans.length, 2);
  current = (await request('GET', 'timer')).body;
  await command('jump', { index: 1 });
  assert.equal(display().title, 'Announcements');
  await command('hold');
  assert.equal(display().hold, true);
  assert.equal((await local('hold')).status, 200);
  assert.equal(display().hold, false);
  assert.equal((await local('cue')).status, 200);
  assert.equal(display().cue, 'Stage standby');
  assert.equal(JSON.stringify([...storage]), savedLive);
  assert.equal(calls.length, previousCalls);
  ctx = boot(true);
  assert.equal(display().setupRequired, true);
  assert.equal((await request('GET', 'timer')).status, 401);
  assert.equal(JSON.stringify([...storage]), savedLive);

});
