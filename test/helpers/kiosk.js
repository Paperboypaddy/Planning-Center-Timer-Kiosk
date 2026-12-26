'use strict';

// Runs the bundle that every native kiosk embeds, with a stand-in for the
// compiled half of the app. For tests and synthetic tools only.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const vm = require('node:vm');
const { buildHost } = require('../../tv-host/build');
const { once } = require('node:events');
const bcrypt = require('bcryptjs');
const { idToken } = require('../../tv-host/qa-pco');

const PCO = 'https://api.planningcenteronline.com';
const sha256 = data => crypto.createHash('sha256').update(data);
const certificateFile = path.resolve(__dirname, '../../mobile/test/fixtures/kiosk1-cert.pem');
const tls = () => ({ cert: fs.readFileSync(certificateFile), key: fs.readFileSync(certificateFile.replace('-cert', '-key')) });
const certificate = () => new crypto.X509Certificate(tls().cert).raw;

const SYMBOLS = '🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕';
// Every app works out the same five symbols from the certificate and nonce.
function symbols(der, nonce) {
  const pool = [...SYMBOLS];
  return [...sha256(Buffer.concat([der, nonce])).digest().subarray(0, 5)].map(byte => pool.splice(byte % pool.length, 1)[0]).join(' ');
}

const bundles = {};
function bundle(platform = '') {
  if (!bundles[platform]) {
    bundles[platform] = new vm.Script(buildHost(platform), { filename: 'host.js' });
  }
  return bundles[platform];
}

// What the app answers at once. `other` handles anything platform specific.
function nativeCalls({ storage, identity, other, elapsedMs = Date.now }) {
  return (method, raw) => {
    const args = JSON.parse(raw);
    let value;
    switch (method) {
      case 'elapsedMs': value = elapsedMs(); break;
      case 'qaPco': value = false; break;
      case 'read': value = storage.get(args.name); break;
      case 'save': storage.set(args.name, args.value); break;
      case 'remove': storage.delete(args.name); break;
      case 'exists': value = storage.has(args.name); break;
      case 'readText': value = storage.get(args.name); break;
      case 'writeText': storage.set(args.name, args.text); break;
      case 'rename': storage.set(args.to, storage.get(args.from)); storage.delete(args.from); break;
      case 'randomBytes': value = [...crypto.randomBytes(args.count)]; break;
      case 'base64': value = Buffer.from(args.bytes).toString('base64'); break;
      case 'randomToken': value = crypto.randomBytes(32).toString('base64url'); break;
      case 'challenge': value = sha256(args.text).digest('base64url'); break;
      case 'sha256Hex': value = sha256(args.text).digest('hex'); break;
      case 'equal': value = args.a === args.b; break;
      case 'uuid': value = crypto.randomUUID(); break;
      case 'fingerprint': value = sha256(identity).digest('base64'); break;
      case 'fingerprintHex': value = sha256(identity).digest('hex'); break;
      case 'symbols': value = symbols(Buffer.from(identity), Buffer.from(args.nonce, 'base64')); break;
      default: value = other(method, args);
    }
    return JSON.stringify({ ok: true, value: value ?? null });
  };
}

// A Linux kiosk. Options:
//   config    an existing config file, in any older format
//   device    what the computer has: cec, wifi, setup, headless, canReboot...
//   commands  { [name]: args => ({ ok, out, error }) } for the app's commands
//   pcoBase   a mock Planning Center Services API; releases(url) mocks GitHub
//   services  optional in-memory Services API, returns [status, json] for a URL
//   people    { [code]: identity claims }. Without it every code signs in.
//   refreshReply()  optional [status, body] for a synthetic OAuth refresh
//   now       the clock
//   radio     the network cards, which a test may change at any time:
//               addresses  [{ device, address, prefix }], up now
//               bluetooth  whether the adapter works; `running` and `phone` follow
//               uptime     milliseconds; a kiosk that sleeps moves it on
function createKiosk({ config, cueHttp, device, commands = {}, pcoBase, services, releases, people, refreshReply, accessToken = 'synthetic-access', now = Date.now, elapsedMs = now, radio } = {}) {
  const storage = new Map(config ? [['host.config', config]] : []);
  const identity = certificate();
  const ran = [], tokenRequests = [];
  const info = { version: '2026.8.5', updateRepo: 'example/kiosk', headless: false, cec: false, wifi: false, setup: null,
    canUpdate: false, canReboot: false, legacyKey: null, ...device };

  const cards = radio || { addresses: [{ device: 'eth0', address: '192.0.2.4', prefix: 24 }], uptime: 0 };
  const addresses = () => cards.addresses.map(card => ({ ...card, url: `https://${card.address}:8443` }));
  const hotspot = up => {
    cards.addresses = cards.addresses.filter(({ address }) => address !== '10.42.0.1');
    if (up) cards.addresses.push({ device: 'wlan0', address: '10.42.0.1', prefix: 24 });
    return { ok: true, out: '' };
  };
  const radios = {
    'bluetooth-start': () => ({ ok: cards.running = !!cards.bluetooth }),
    'bluetooth-stop': () => { cards.running = false; },
    'hotspot-start': () => hotspot(true),
    'hotspot-stop': () => hotspot(false),
    sleep: ({ ms }) => { cards.uptime += ms; },
  };

  async function request({ method, url, headers, body }) {
    const reply = (status, data) => ({ status, body: data === undefined ? '' : JSON.stringify(data), headers: {} });
    if (url.startsWith(PCO + '/oauth/')) {
      const form = Object.fromEntries(new URLSearchParams(body));
      tokenRequests.push({ path: url.slice(PCO.length), form });
      if (url.endsWith('/revoke')) return reply(200, {});
      const result = { access_token: accessToken, refresh_token: 'synthetic-refresh-' + tokenRequests.length, expires_in: 3600 };
      if (form.grant_type === 'refresh_token') return reply(...(refreshReply?.() ?? [200, result]));
      const claims = people ? people[form.code] : { organization_name: 'Example Church' };
      if (!claims) return reply(400, { error: 'invalid_grant' });
      // Time travel in a rehearsal also advances the mock issuer's clock.
      const timedClaims = { exp: Math.floor(now() / 1000) + result.expires_in, ...claims };
      return reply(200, { ...result, id_token: idToken(form.code_verifier, text => sha256(text).digest('base64url'), timedClaims) });
    }
    if (releases && url.startsWith('https://api.github.com/')) return reply(...releases(url));
    if (services && url.startsWith(PCO + '/services/v2/')) return reply(...await services(new URL(url)));
    if (!pcoBase || !url.startsWith(PCO + '/services/v2')) throw new Error('Unexpected request to ' + url);
    const response = await fetch(pcoBase + url.slice((PCO + '/services/v2').length), { method, headers });
    return { status: response.status, body: await response.text(), headers: { 'retry-after': response.headers.get('retry-after') } };
  }

  async function run(name, raw) {
    const args = JSON.parse(raw);
    let value;
    switch (name) {
      case 'http': value = await request(args); break;
      case 'hash': value = await bcrypt.hash(args.password, 4); break;
      case 'verify': value = await bcrypt.compare(args.password, args.hash); break;
      default:
        ran.push({ name, ...args });
        value = commands[name] || radios[name] ? await (commands[name] || radios[name])(args) : { ok: true, out: '' };
    }
    return JSON.stringify({ ok: true, value });
  }

  function boot() {
    const context = vm.createContext({ setTimeout, clearTimeout, TVNativeDemo: false, TVNativeDesktop: true,
      TVNative: { run, cueHttp, call: nativeCalls({ storage, identity, elapsedMs, other: method => {
        if (method === 'device') return info;
        if (method === 'uptime') return cards.uptime;
        if (method === 'addresses') return addresses();
        if (method === 'bluetooth') return { running: !!cards.running, phone: !!cards.phone };
        throw new Error('Unknown native call ' + method);
      } }) } });
    vm.runInContext('Date', context).now = now;
    bundle('linux').runInContext(context);
    const parse = (route, body, method) => {
      const url = new URL(route, 'https://kiosk.local/api/');
      return { method: method || (body === undefined ? 'GET' : 'POST'), path: url.pathname, query: Object.fromEntries(url.searchParams), body };
    };
    const dispatch = async message => JSON.parse(await context.serviceTimerDispatch(JSON.stringify(message)));
    return {
      dispatch,
      cueTick: () => context.serviceTimerCueTick(),
      tick: () => context.serviceTimerTick(),
      refresh: () => context.serviceTimerRefresh(),
      watch: () => context.serviceTimerNetwork(),
      display: (shown = addresses().map(({ url }) => url)) => JSON.parse(context.serviceTimerDisplay(JSON.stringify(shown))),
      // The kiosk's own window.
      async local(route, body, method) {
        const { status, body: data } = JSON.parse(await context.serviceTimerDispatchLocal(JSON.stringify(parse(route, body, method))));
        return { status, data };
      },
      // One paired phone with its own session.
      phone(peer = '192.0.2.10', via) {
        let cookie;
        return async (route, body, { method, headers } = {}) => {
          const reply = await dispatch({ ...parse(route, body, method), peer, via, headers: { 'content-type': 'application/json', ...(cookie && { cookie }), ...headers } });
          if (reply.headers['Set-Cookie']) cookie = reply.headers['Set-Cookie'].split(';')[0];
          return { status: reply.status, data: reply.body, headers: reply.headers };
        };
      },
    };
  }
  return { boot, storage, ran, tokenRequests, config: () => storage.get('host.config'), timerFile: () => storage.get('host.timer.json'),
    fingerprint: sha256(identity).digest('base64') };
}

const setupToken = kiosk => new URL(kiosk.display().locator).searchParams.get('setupToken');

// Serves a booted kiosk on this computer: HTTPS as phones and TVs see it, and
// plain HTTP with what the kiosk's own window can do. `dispatch` and `display`
// can come from another host.
async function listen({ dispatch, display, local }, { port = 0, httpsPort = 0 } = {}) {
  async function read(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url, 'https://kiosk.local');
    return { method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, headers: request.headers };
  }
  const serve = handler => async (request, response) => {
    try {
      const { status, body, headers = {} } = await handler(await read(request));
      const text = JSON.stringify(body);
      response.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }).end(text);
    } catch { response.writeHead(500).end(); }
  };
  const phones = https.createServer(tls(), serve(message => dispatch({ ...message, peer: '192.0.2.33' }))).listen(httpsPort, '127.0.0.1');
  await once(phones, 'listening');
  const address = `https://127.0.0.1:${phones.address().port}`;
  const own = http.createServer(serve(async ({ method, path: route, query, body }) => {
    if (route === '/api/display') return { status: 200, body: display([address]) };
    const { status, data } = await local(route.slice(5) + '?' + new URLSearchParams(query), body ?? undefined, method);
    return { status, body: data };
  })).listen(port, '127.0.0.1');
  await once(own, 'listening');
  return { port: own.address().port, httpsPort: phones.address().port, async close() {
    for (const server of [own, phones]) { server.close(); server.closeAllConnections(); }
  } };
}

module.exports = { bundle, certificate, createKiosk, listen, nativeCalls, setupToken, symbols };
