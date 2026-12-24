'use strict';

const { createSetup, SetupError } = require('../server/kiosk-setup');
const { mountAuth, mountOperators, mountPlanningCenter } = require('../server/host-routes');
const { createPairing } = require('../server/pairing-session');
const { displaySnapshot } = require('../server/display-view');
const mountTimer = require('../server/timer');
const pco = require('../server/pco');
const auth = require('../server/auth');

// HTTP transport belongs to the native platform. The host is driven by one
// serialized runtime; only dispatch is exposed to LAN requests. The native
// TV calls display() directly so no uncredentialed display route is needed.
function createHost({ store, credentials, tokens, randomToken, challenge, equal, fingerprint, symbols, now = Date.now, configPath, demo = false }) {
  let config = store.load() || { admin: null, operators: [], services: [] };
  if (demo) config = { ...config, services: [{ id: 'sample-sunday', serviceId: '12', serviceTypeId: '1', name: 'Demo service · Sample Sunday' }] };
  const routes = new Map();
  const scope = {};
  let pcoConnected = demo;
  const capabilities = { productionSuite: 1, timingModes: 1, pcoOAuth: demo ? 0 : 1, nativeHost: 1, ...(demo && { demoHost: 1 }) };
  function save(next) { store.save(next); config = next; }
  const api = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler)]));
  const response = (status, body) => ({ status, body, headers: { 'Cache-Control': 'no-store' } });
  const setup = createSetup({ now, randomToken, challenge, equal, tokens, storage: credentials,
    admin: {
      configured: () => !!config.admin,
      async create(username, password) {
        const account = { username, role: 'admin', passwordHash: await auth.hashPassword(password) };
        save({ ...config, admin: account });
        return account;
      },
    },
  });
  const host = {
    accounts: { admin: () => config.admin, operators: () => config.operators, save: changes => save({ ...config, ...changes }) },
    sessions: {
      current: req => auth.getSession(auth.sessionToken(req), scope),
      issue: (req, res, account) => auth.setSessionCookie(res, auth.createSession(account.username, { role: account.role, scope }), true),
      end: (req, res) => { auth.destroySession(auth.sessionToken(req)); auth.clearSessionCookie(res); },
      revoke: username => auth.revokeSessions(username, scope),
    },
    peer: req => req.peer,
    trusted: () => false, // A TV has no local browser; every request is a phone.
    setup,
    credential: demo ? async () => 'synthetic-demo' : setup.credential,
    services: { list: () => config.services, save: services => save({ ...config, services }) },
    organization: { get: () => config.organization, set: organization => save({ ...config, organization }) },
    signal: () => AbortSignal.timeout(20000),
    newId: randomToken,
  };
  const pairing = createPairing({ now, newId: randomToken, issue() {
    const nonce = randomToken().replace(/-/g, '+').replace(/_/g, '/') + '=';
    return { nonce, emojis: symbols(nonce) };
  } });
  const timer = mountTimer(api, { configPath, findService: id => config.services.find(s => s.id === id),
    pcoApiKey: host.credential, connected: () => true, activate() {} });
  mountAuth(api, host);
  mountOperators(api, host);
  const planningCenter = mountPlanningCenter(api, host);
  async function pcoStatus() {
    const status = await planningCenter.status();
    pcoConnected = demo || status.connected;
    return status;
  }
  if (demo) {
    // Sample plans only. The demo never contacts Planning Center.
    api.get('/api/pco/status', (req, res) => res.json({ connected: true, configured: true, oauthSupported: false,
      signInRequired: false, organization: 'Demo auditorium' }));
    const refuse = (req, res) => res.status(409).json({ error: 'Demo mode uses sample plans.' });
    for (const path of ['start', 'finish', 'disconnect']) api.post(`/api/pco/oauth/${path}`, refuse);
    api.delete('/api/pco/oauth', refuse);
  } else {
    // Load the last connection status for the idle TV before a phone signs in.
    void pcoStatus().catch(() => {});
  }
  api.post('/api/pairing/start', (req, res) => {
    if (!config.admin) return res.status(409).json({ error: 'Scan the first-run QR code on the TV.' });
    pairing.start(req, res);
  });
  api.post('/api/pairing/finish', pairing.finish);
  api.post('/api/pairing/showqr', (req, res) => { pairing.showQr(); res.json({ ok: true, ttl: 60000 }); });
  api.get('/api/state', (req, res) => res.json({ services: config.services, adminConfigured: !!config.admin,
    kiosk: { connected: true }, capabilities }));
  api.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: true } }));
  api.get('/api/tv/status', (req, res) => res.json({ supported: true, connected: true, power: 'on' }));
  api.post('/api/deselect', (req, res) => {
    if (req.body?.revision && req.body.revision !== timer.revision()) return res.status(409).json({ error: 'The timer changed. Refresh and retry.' });
    if (!timer.close(req.actor)) return res.status(409).json({ error: 'Release emergency hold first.' });
    res.json({ ok: true });
  });

  const publicRoutes = new Set(['GET /api/auth/status', 'POST /api/auth/setup', 'POST /api/auth/login', 'POST /api/pairing/start', 'POST /api/pairing/finish']);
  async function dispatch({ method, path, headers = {}, body, peer, query = {} }) {
    const key = `${method} ${path}`;
    if (headers.origin) return response(403, { error: 'Use the Service Timer app.' });
    if (method !== 'GET' && method !== 'DELETE' && !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) return response(415, { error: 'Expected JSON.' });
    const route = routes.get(key);
    if (!route) return response(404, { error: 'Unknown kiosk route.' });
    const req = { method, path: path.slice(4), headers, body, peer, query };
    req.actor = auth.getSession(auth.sessionToken(req), scope);
    const result = response(200, {});
    const res = { status(code) { result.status = code; return this; }, set(name, value) { result.headers[name] = value; return this; },
      setHeader(name, value) { return this.set(name, value); }, json(value) { result.body = value; return this; } };
    try {
      if (!publicRoutes.has(key)) {
        if (!req.actor) return response(401, { error: 'Sign in first.' });
        let allowed = false;
        if (key === 'GET /api/pco/status') allowed = true;
        else auth.requireRole(req, res, () => { allowed = true; });
        if (!allowed) return result;
      }
      await route(req, res);
      // Sign-in, disconnect and an expired grant all change the TV screen.
      if (!demo && req.path.startsWith('/pco/')) await pcoStatus().catch(() => {});
      return result;
    } catch (error) {
      if (error instanceof SetupError) return response(error.status, { error: error.message, ...(error.code && { code: error.code }) });
      if (error instanceof pco.PcoError) return response(502, { error: error.message, code: error.code });
      return response(502, { error: 'Could not complete the kiosk request.' });
    }
  }

  function display(addresses) {
    return displaySnapshot({ timer, setup, pairing, location: { addresses, fingerprint }, setupRequired: !config.admin,
      pcoConnected, organization: demo ? 'Demo auditorium' : config.organization });
  }
  async function demoAction(action) {
    if (!demo) return { status: 403 };
    if (action === 'pair') { pairing.showQr(); return { status: 200 }; }
    const actor = { username: 'TV demo', role: 'admin' };
    const invoke = async (method, body = {}) => {
      let status = 200, result;
      const res = { status(code) { status = code; return this; }, set() { return this; }, json(value) { result = value; return this; } };
      await routes.get(`${method} /api/timer`)({ actor, body, query: {} }, res);
      return { status, body: result };
    };
    if (!timer.active() || action === 'load') {
      if (timer.holding()) return { status: 409 };
      return invoke('POST', { action: 'load', id: 'sample-sunday', revision: timer.revision() });
    }
    const current = (await invoke('GET')).body;
    const body = { revision: current.revision, indexAtClick: current.index };
    switch (action) {
      case 'toggle': body.action = current.deadline == null ? 'start' : 'pause'; break;
      case 'next': body.action = 'jump'; body.index = (current.index + 1) % current.items.length; break;
      case 'hold': body.action = current.hold ? 'releaseHold' : 'hold'; break;
      case 'cue': body.action = current.cue ? 'clearCue' : 'cue'; body.text = 'Stage standby'; break;
      case 'timing': body.action = 'timingMode'; body.mode = current.timingMode === 'schedule' ? 'duration' : 'schedule'; break;
      case 'reset': body.action = 'reset'; break;
      default: return { status: 400 };
    }
    return invoke('POST', body);
  }
  return { dispatch, display, demoAction, refresh: async () => { if (!demo) await setup.credential(); await pcoStatus(); }, pcoStatus };
}

module.exports = { createHost };
