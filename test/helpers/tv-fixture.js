'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { idToken } = require('../../tv-host/qa-pco');

function tvFixture(dir, identity = 'synthetic') {
  const bundleFile = path.join(dir, 'host.js');
  execFileSync(process.execPath, [path.join(__dirname, '../../tv-host/build.js'), bundleFile]);
  const bundle = fs.readFileSync(bundleFile, 'utf8');
  const storage = new Map();
  const calls = [];
  const person = {}; // Claims for the next Planning Center sign-in.
  const startTime = new Date().toISOString();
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
      case 'fingerprint': value = crypto.createHash('sha256').update(identity).digest('base64'); break;
      case 'fingerprintHex': value = crypto.createHash('sha256').update(identity).digest('hex'); break;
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
          value = response({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 7200,
            id_token: idToken(form.get('code_verifier'), text => crypto.createHash('sha256').update(text).digest('base64url'), person) });
        } else if (url.pathname === '/oauth/revoke') value = response({});
        else if (url.pathname === '/services/v2') value = response({ data: { id:'1', attributes:{ name:'Synthetic church' } } });
        else if (url.pathname.endsWith('/folders')) value = response({ data: [] });
        else if (url.pathname.endsWith('/service_types')) value = response({ data: [{ id:'1', attributes:{ name:'Sunday' } }] });
        else if (url.pathname.endsWith('/plans')) value = response({ data: [{ id:'12', attributes:{ title:'Service', short_dates:'Dec 24' } }] });
        else if (url.pathname.endsWith('/items')) value = response({ data: [{ id:'1', attributes:{ title:'Welcome', sequence:1, length:60 } }, { id:'2', attributes:{ title:'Message', sequence:2, length:300 } }] });
        else if (url.pathname.endsWith('/plan_times')) value = response({ data: [{ id:'1', attributes:{ starts_at:startTime, time_type:'service' } }] });
        else throw new Error('Unexpected synthetic URL');
        if (!url.pathname.startsWith('/oauth/')) assert.equal(args.headers.Authorization, 'Bearer fixture-access');
        break;
      }
      default: throw new Error(`Missing test operation ${method}`);
    }
    return JSON.stringify({ ok: true, value: value ?? null });
  }
  function boot({ demo = false, desktop = false } = {}) {
    const demoCall = (method, raw) => {
      assert.ok(!['http','read','save','remove','exists','readText','writeText','rename'].includes(method), `Demo attempted platform access: ${method}`);
      return call(method, raw);
    };
    const context = vm.createContext({ TVNative: { call: demo ? demoCall : call }, TVNativeDemo: demo, TVNativeDesktop: desktop, setTimeout, clearTimeout });
    vm.runInContext(bundle, context);
    return context;
  }
  return { boot, storage, calls, person };
}
module.exports = { tvFixture };
