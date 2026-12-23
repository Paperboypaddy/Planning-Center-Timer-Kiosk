'use strict';

const { createSetup, SetupError, validPassword } = require('./setup');
const mountTimer = require('../server/timer');
const pco = require('../server/pco');
const auth = require('../server/auth');

// HTTP transport belongs to the native platform. The host is driven by one
// serialized runtime; only dispatch is exposed to LAN requests. The native
// TV calls display() directly so no uncredentialed display route is needed.
function createHost({ store, credentials, tokens, randomToken, challenge, equal, fingerprint, symbols, now = Date.now, configPath, demo = false }) {
  let config = store.load() || { admin: null, operators: [], services: [] };
  if (demo) config = { ...config, services: [{ id: 'sample-sunday', serviceId: '12', serviceTypeId: '1', name: 'Demo service · Sample Sunday', displayType: '', countdownMode: '' }] };
  const routes = new Map();
  const scope = {};
  let pairing;
  let nextPairAt = 0;
  let qrUntil = 0;
  let pcoConnected = demo;
  const capabilities = { productionSuite: 1, timingModes: 1, pcoOAuth: demo ? 0 : 1, nativeHost: 1, ...(demo && { demoHost: 1 }) };
  function save(next) { store.save(next); config = next; }
  function accountFor(username) {
    if (config.admin?.username === username) return config.admin;
    return config.operators.find(account => account.username === username);
  }
  const publicAccount = ({ username, role }) => ({ username, role });
  const api = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler)]));
  const response = (status, body) => ({ status, body, headers: { 'Cache-Control': 'no-store' } });
  function session(res, account) {
    auth.setSessionCookie(res, auth.createSession(account.username, { role: account.role, scope }), true);
  }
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
  async function pcoStatus() {
    if (demo) return { connected: true, configured: true, oauthSupported: false, signInRequired: false, organization: 'Demo auditorium' };
    const status = await setup.status();
    pcoConnected = status.connected;
    return { ...status, organization: status.connected ? config.organization || null : null };
  }
  // Load the last connection status for the idle TV even before a phone signs in.
  void pcoStatus().catch(() => {});
  const timer = mountTimer(api, { configPath, findService: id => config.services.find(s => s.id === id),
    pcoApiKey: demo ? async () => 'synthetic-demo' : setup.credential, kiosk: { connected: true }, nativeOnly: true, activate() {} });
  api.get('/api/auth/status', (req, res) => res.json({ authenticated: !!req.actor,
    setupRequired: !config.admin, setupTokenRequired: !config.admin,
    ...(req.actor && { account: publicAccount(req.actor) }) }));
  api.post('/api/auth/setup', async (req, res) => {
    const account = await setup.createAdmin(req.body);
    session(res, account);
    res.json({ authenticated: true, setupRequired: false, account: publicAccount(account) });
  });
  api.post('/api/auth/login', async (req, res) => {
    if (auth.loginLockedOut(req.peer)) return res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' });
    const { username, password } = req.body || {};
    const account = accountFor(username);
    if (!validPassword(password) || !account ||
        !(await auth.verifyPassword(password, account.passwordHash)) || accountFor(username) !== account) {
      auth.recordLoginFailure(req.peer);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    auth.clearLoginFailures(req.peer);
    session(res, account);
    res.json({ authenticated: true, account: publicAccount(account) });
  });
  api.post('/api/auth/logout', (req, res) => {
    auth.destroySession(auth.sessionToken(req));
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });
  api.post('/api/pairing/start', (req, res) => {
    if (!config.admin) return res.status(409).json({ error: 'Scan the first-run QR code on the TV.' });
    if (now() < nextPairAt || pairing?.expiresAt > now()) return res.status(429).json({ error: 'Please wait before pairing again.' });
    const nonce = randomToken().replace(/-/g, '+').replace(/_/g, '/') + '=';
    pairing = { id: randomToken(), nonce, emojis: symbols(nonce), expiresAt: now() + 30000, shown: false };
    nextPairAt = now() + 4000;
    res.json({ id: pairing.id, nonce, ttl: 30000 });
  });
  api.post('/api/pairing/finish', (req, res) => {
    if (!pairing || pairing.id !== req.body?.id || pairing.expiresAt <= now()) return res.status(409).json({ error: 'Pairing expired. Try again.' });
    if (req.body.confirm && !pairing.shown) return res.status(409).json({ error: 'Wait for the TV symbols.' });
    pairing = undefined;
    res.json({ ok: true });
  });
  api.post('/api/pairing/showqr', (req, res) => { qrUntil = now() + 60000; res.json({ ok: true }); });
  api.get('/api/state', (req, res) => res.json({ services: config.services, adminConfigured: !!config.admin,
    kiosk: { connected: true }, capabilities }));
  api.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: true } }));
  api.get('/api/tv/status', (req, res) => res.json({ supported: true, connected: true, power: 'on' }));
  api.get('/api/operators', (req, res) => res.json({ accounts: [
    ...(config.admin ? [{ ...publicAccount(config.admin), primary: true }] : []), ...config.operators.map(publicAccount),
  ] }));
  api.post('/api/operators', async (req, res) => {
    const { username: raw, password, role } = req.body || {};
    const username = typeof raw === 'string' ? raw.trim() : '';
    const existing = accountFor(username);
    if (!username || username.length > 80 || (existing && existing === config.admin) || !auth.ROLES.includes(role) ||
        (!existing && config.operators.length >= 100) ||
        ((!existing || password !== undefined) && !validPassword(password))) {
      return res.status(400).json({ error: 'Enter a valid username, password and role.' });
    }
    const passwordHash = password === undefined ? existing.passwordHash : await auth.hashPassword(password);
    if (accountFor(username) !== existing) return res.status(409).json({ error: 'Account changed. Try again.' });
    const account = { username, role, passwordHash };
    save({ ...config, operators: [...config.operators.filter(a => a !== existing), account] });
    auth.revokeSessions(username, scope);
    res.json({ account: publicAccount(account) });
  });
  api.post('/api/operators/remove', (req, res) => {
    const username = req.body?.username;
    if (!config.operators.some(a => a.username === username)) return res.status(404).json({ error: 'Account not found.' });
    save({ ...config, operators: config.operators.filter(a => a.username !== username) });
    auth.revokeSessions(username, scope);
    res.json({ ok: true });
  });
  api.get('/api/pco/status', async (req, res) => res.json(await pcoStatus()));
  api.post('/api/pco/oauth/start', async (req, res) => demo ? res.status(409).json({ error: 'Demo mode uses sample plans.' }) : res.json(await setup.start(req.actor)));
  api.post('/api/pco/oauth/finish', async (req, res) => {
    if (demo) return res.status(409).json({ error: 'Demo mode uses sample plans.' });
    await setup.finish(req.actor, req.body);
    let organization = null;
    try { organization = await pco.organizationName({ apiKey: await setup.credential(), signal: AbortSignal.timeout(20000) }); }
    catch { /* Some accounts do not provide an organization name. */ }
    save({ ...config, organization });
    res.json(await pcoStatus());
  });
  async function disconnect(req, res) {
    if (demo) return res.status(409).json({ error: 'Demo mode uses sample plans.' });
    await setup.disconnect(req.actor);
    save({ ...config, organization: null });
    res.json(await pcoStatus());
  }
  api.delete('/api/pco/oauth', disconnect);
  api.post('/api/pco/oauth/disconnect', disconnect);
  async function plans() {
    const apiKey = demo ? 'synthetic-demo' : await setup.credential();
    if (!apiKey) throw new SetupError(400, 'Sign in to Planning Center first.', 'unauthorized');
    return pco.listPlanGroups({ apiKey, signal: AbortSignal.timeout(20000) });
  }
  api.get('/api/pco/plans', async (req, res) => {
    const groups = await plans();
    const existing = new Set(config.services.map(service => service.serviceId));
    for (const group of groups) for (const type of group.serviceTypes) for (const plan of type.plans) plan.existing = existing.has(plan.id);
    res.json({ groups });
  });
  api.post('/api/pco/import', async (req, res) => {
    const ids = req.body?.planIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => !/^\d+$/.test(id))) return res.status(400).json({ error: 'Choose a service plan.' });
    const groups = await plans();
    const available = groups.flatMap(group => group.serviceTypes.flatMap(type => type.plans));
    const services = [...config.services];
    const created = [];
    const skipped = [];
    for (const id of new Set(ids)) {
      const plan = available.find(p => p.id === id);
      if (!plan || services.some(service => service.serviceId === id)) { skipped.push({ id }); continue; }
      const service = { id: randomToken(), serviceId: id, serviceTypeId: plan.serviceTypeId,
        name: `${plan.serviceTypeName} · ${plan.shortDates || plan.sortDate || id}`, displayType: '', countdownMode: '' };
      created.push(service);
      services.push(service);
    }
    save({ ...config, services });
    res.json({ ok: true, created, skipped });
  });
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
      return result;
    } catch (error) {
      if (error instanceof SetupError) return response(error.status, { error: error.message, ...(error.code && { code: error.code }) });
      if (error instanceof pco.PcoError) return response(502, { error: error.message, code: error.code });
      return response(502, { error: 'Could not complete the kiosk request.' });
    }
  }

  function display(addresses) {
    let locator = null;
    if (!config.admin) locator = setup.setupQr(addresses, fingerprint)?.locator || null;
    else if ((qrUntil > now() || !timer.active()) && addresses.length) {
      const params = addresses.slice(0, 5).map(address => `address=${encodeURIComponent(address)}`);
      locator = `servicetimer://pair?${params.join('&')}&id=${encodeURIComponent(fingerprint)}`;
    }
    const symbol = pairing?.expiresAt > now() ? pairing.emojis : null;
    if (symbol) pairing.shown = true;
    return { ...timer.displaySnapshot(), setupRequired: !config.admin, pcoConnected, organization: demo ? 'Demo auditorium' : pcoConnected ? config.organization || null : null, locator, symbols: symbol };
  }
  async function demoAction(action) {
    if (!demo) return { status: 403 };
    if (action === 'pair') { qrUntil = now() + 60000; return { status: 200 }; }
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
