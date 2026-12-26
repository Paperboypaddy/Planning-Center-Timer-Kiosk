'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { pinnedKiosk } = require('./kiosk');
const { color } = require('../design/tokens.json');

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/panel.css', ['panel.css', 'text/css']],
  ...['panel', 'edit', 'timer', 'connection', 'services', 'report'].map(name => ['/' + name + '.mjs', [name + '.mjs', 'text/javascript']]),
]);
const palette = ':root {' + Object.entries(color).map(([key, value]) => '--' + key + ':' + value).join(';') + '}';
const routes = new Set(['POST /api/auth/login', 'POST /api/auth/logout', 'GET /api/timer', 'POST /api/timer',
  'GET /api/timer/history', 'GET /api/pco/plans', 'POST /api/pco/import',
  'GET /api/state', 'POST /api/timer/plan', 'POST /api/deselect', 'POST /api/timer/control']);

async function readBody(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new Error();
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  return body;
}

async function startRemote(kiosk) {
  // Only this process sees the upstream cookies. Each tab has its own
  // short-lived handle, never sent by the browser automatically or persisted.
  const sessions = new Map();
  const server = http.createServer(async (req, res) => {
    const { method, url, headers } = req;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'");
    const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const reject = () => json(403, { error: 'Open the remote from the link in the terminal.' });
    if (headers.host !== host || (headers.origin && headers.origin !== base) ||
        (headers['sec-fetch-site'] && !['none', 'same-origin'].includes(headers['sec-fetch-site']))) return reject();

    if (method === 'GET' && files.has(url)) {
      const [name, type] = files.get(url);
      const source = await fs.promises.readFile(path.join(__dirname, name), 'utf8').catch(() => null);
      if (!source) return json(404, { error: 'Missing remote file.' });
      return res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(url === '/panel.css' ? palette + '\n' + source : source);
    }
    const info = method === 'GET' && url === '/remote.json';
    if (!info && !routes.has(method + ' ' + url)) return json(404, { error: 'Unknown route.' });
    if (headers['x-service-timer'] !== 'web' || (method === 'POST' && headers.origin !== base)) return reject();

    const login = url === '/api/auth/login';
    const key = headers['x-panel-session'];
    if (sessions.get(key)?.expires <= Date.now()) sessions.delete(key);
    const session = sessions.get(key);
    if (!info && !login && !session) return json(401, { error: 'Sign in again.' });
    let body;
    if (method === 'POST') {
      try { body = await readBody(req); }
      catch { return json(400, { error: 'Expected a JSON object.' }); }
      if (url === '/api/timer/control' && !['take', 'release'].includes(body.action)) {
        return json(400, { error: 'Choose Take control or Release control.' });
      }
    }
    if (url === '/api/auth/logout') sessions.delete(key);
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 26000);
    res.on('close', () => abort.abort());
    try {
      // Verify the selected kiosk before asking the operator for credentials.
      const result = await kiosk.dispatch({ method, path: info ? '/api/auth/status' : url, body, signal: abort.signal,
        headers: { 'content-type': 'application/json', ...(!info && !login && { cookie: session.cookie }) } });
      if (info && result.status === 200) {
        if (typeof result.body?.setupRequired !== 'boolean') throw new Error();
        return json(200, { address: kiosk.address, demo: !!kiosk.demo, setupRequired: result.body.setupRequired });
      }
      if (login && result.status === 429) {
        const seconds = Number(result.headers?.['Retry-After']);
        if (Number.isInteger(seconds) && seconds > 0 && seconds <= 3600) res.setHeader('Retry-After', seconds);
      }
      if (result.status === 401 && result.body?.code !== 'unauthorized') sessions.delete(key);
      if (login && result.status === 200) {
        const cookie = result.headers['Set-Cookie']?.split(';')[0];
        if (!/^kiosk_session=[a-f0-9]{64}$/.test(cookie)) throw new Error();
        for (const [id, value] of sessions) if (value.expires <= Date.now()) sessions.delete(id);
        const id = randomUUID();
        sessions.set(id, { cookie, expires: Date.now() + 86400000 });
        res.setHeader('X-Panel-Session', id);
      }
      // The chooser only needs service names and IDs from kiosk settings.
      if (url === '/api/state' && result.status === 200) {
        return json(200, { services: result.body.services.map(({ id, name, serviceId }) => ({ id, name, serviceId })) });
      }
      if (url === '/api/timer' && body?.action === 'load' && result.status === 502) {
        return json(502, { error: result.body.error, code: 'load_failed' });
      }
      json(result.status, result.body);
    } catch (error) {
      if (error.code === 'certificate_changed') {
        return json(502, { code: error.code, error: 'Certificate does not match. Verify the kiosk address and fingerprint before restarting the remote.' });
      }
      json(502, { code: 'kiosk_unavailable', error: 'Cannot reach the kiosk. Check its power and network connection.' });
    } finally { clearTimeout(timeout); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const base = 'http://' + host;
  return { base, async close() {
    server.close();
    server.closeAllConnections();
    sessions.clear();
    await kiosk.close?.();
  } };
}

async function main(args) {
  const kiosk = args.length === 1 && args[0] === '--demo' ? await require('./demo').demoKiosk()
    : args.length === 2 ? pinnedKiosk(...args) : null;
  if (!kiosk) throw new Error('Invalid arguments');
  const remote = await startRemote(kiosk);
  console.log('Service Timer · ' + kiosk.address + '\nOpen ' + remote.base + ' on this computer. Press Ctrl+C to stop.');
}
if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Cannot start the remote. Use node web/remote.js --demo or node web/remote.js HTTPS_ADDRESS SHA256_FINGERPRINT');
  process.exitCode = 1;
});

module.exports = { startRemote };
