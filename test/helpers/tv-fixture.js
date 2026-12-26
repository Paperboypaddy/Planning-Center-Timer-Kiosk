'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { idToken } = require('../../tv-host/qa-pco');
const { bundle, nativeCalls } = require('./kiosk');

// An Apple TV, Android TV, Mac or Windows kiosk with one synthetic person.
function tvFixture(identity = 'synthetic', elapsedMs) {
  const storage = new Map();
  const calls = [];
  const person = {}; // Claims for the next Planning Center sign-in.
  const startTime = new Date().toISOString();
  const response = (data) => ({ status: 200, body: JSON.stringify(data), headers: {} });
  const call = nativeCalls({ storage, identity, elapsedMs, other(method, args) {
    let value;
    switch (method) {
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
    return value;
  } });
  function boot({ demo = false, desktop = false, sendCue, sendHttp } = {}) {
    const demoCall = (method, raw) => {
      assert.ok(!['http','read','save','remove','exists','readText','writeText','rename'].includes(method), `Demo attempted platform access: ${method}`);
      return call(method, raw);
    };
    const context = vm.createContext({ TVNative: { sendCue, sendHttp, call: demo ? demoCall : call }, TVNativeDemo: demo, TVNativeDesktop: desktop, setTimeout, clearTimeout });
    bundle().runInContext(context);
    return context;
  }
  return { boot, storage, calls, person };
}

// One client with its own cookie, like one phone.
function tvPhone(context, address = '192.0.2.10') {
  let cookie;
  return async (route, body, peer = address) => {
    const reply = JSON.parse(await context.serviceTimerDispatch(JSON.stringify({
      method: body === undefined ? 'GET' : 'POST', path: '/api/' + route, body, peer,
      headers: { 'content-type': 'application/json', ...(cookie && { cookie }) },
    })));
    if (reply.headers['Set-Cookie']) cookie = reply.headers['Set-Cookie'].split(';')[0];
    return { status: reply.status, data: reply.body };
  };
}

module.exports = { tvFixture, tvPhone };
