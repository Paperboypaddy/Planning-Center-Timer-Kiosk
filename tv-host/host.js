'use strict';

const { createSetup, SetupError } = require('../server/kiosk-setup');
const { mountAuth, mountOperators, mountPlanningCenter, mountServices } = require('../server/host-routes');
const { nativeDisplays } = require('../server/native-display');
const { createPairing } = require('../server/pairing-session');
const { displaySnapshot } = require('../server/display-view');
const mountTimer = require('../server/timer');
const pco = require('../server/pco');
const auth = require('../server/auth');

// HTTP transport belongs to the native platform. The host is driven by one
// serialized runtime; only dispatch is exposed to LAN requests. The native app
// calls display() directly so no uncredentialed display route is needed.
// `desktop` kiosks also have a settings window, which calls dispatchLocal().
// `linux` adds what a Linux kiosk manages itself (see linux/index.js).
function createHost({ store, credentials, tokens, randomToken, challenge, equal, fingerprint, symbols, now = Date.now, fingerprintHex, configPath, demo = false, desktop = false, linux = null }) {
  let config = store.load() || { admin: null, operators: [], services: [] };
  if (demo) config = { ...config, services: [{ id: 'sample-sunday', serviceId: '12', serviceTypeId: '1', name: 'Demo service · Sample Sunday' }] };
  const routes = new Map();
  const scope = {};
  let pcoConnected = demo;
  const capabilities = { productionSuite: 1, timingModes: 1, pcoOAuth: demo ? 0 : 1, nativeHost: 1, ...(demo && { demoHost: 1 }) };
  function save(next) { store.save(next); config = next; }
  const api = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler)]));
  const response = (status, body) => ({ status, body, headers: { 'Cache-Control': 'no-store' } });
  const church = { get: () => config.church || null, set: value => save({ ...config, church: value }) };
  const setup = createSetup({ now, randomToken, challenge, equal, tokens, church, storage: credentials,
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
      issue: (req, res, account) => auth.setSessionCookie(res, auth.createSession(account.username, { role: account.role, person: account.person, scope }), true),
      end: (req, res) => { auth.destroySession(auth.sessionToken(req)); auth.clearSessionCookie(res); },
      revoke: username => auth.revokeSessions(username, scope),
      revokePeople: () => auth.revokePeople(scope),
      updatePeople: roleOf => auth.updatePeople(scope, roleOf),
    },
    peer: req => req.peer,
    trusted: req => req.local === true, // Only dispatchLocal sets this.
    // Beside a kiosk without a screen, which has no place to show a code.
    nearby: req => !!device?.network.nearby(req),
    network: req => device?.network.status(req),
    setup,
    church,
    fingerprint: () => fingerprint,
    // A key saved by an older kiosk works until someone signs in.
    legacyKey: () => linux?.legacyKey || config.pco?.apiKey || '',
    credential: demo ? async () => 'synthetic-demo' : async () => await setup.credential() || host.legacyKey() || null,
    onConnected() { if (config.pco?.apiKey) save({ ...config, pco: { apiKey: null } }); },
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
    pcoApiKey: host.credential, connected, activate() {} });
  mountAuth(api, host);
  mountOperators(api, host);
  mountServices(api, { ...host, unload: (service, actor) => timer.activeId() !== service.id || timer.close(actor, 'deleted') });
  let addresses = [], displays;
  // Without its own screen, a Linux kiosk counts the TVs that follow it.
  function connected() { return !linux?.headless || displays.connected(); }
  if (!demo) {
    displays = nativeDisplays(api, { store: { list: () => config.nativeDisplays || [], save: displays => save({ ...config, nativeDisplays: displays }) },
      // The native listener speaks only HTTPS.
      secure: () => true, trusted: host.trusted, fingerprint: fingerprintHex, address: () => reachable()[0] || null,
      qrTtl: pairing.qrTtl, screen: () => snapshot({ local: false }), now });
    displays.mountAdmin();
  }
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
    activeServiceId: timer.active() ? timer.activeId() : null, kiosk: { connected: connected() }, capabilities, ...device?.state() }));
  api.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: connected() } }));
  api.get('/api/tv/status', (req, res) => res.json({ supported: true, connected: true, power: 'on' }));
  const device = linux?.mount(api, { config: () => config, save: changes => save({ ...config, ...changes }),
    credential: host.credential, claimed: () => !!config.admin });
  api.post('/api/deselect', (req, res) => {
    if (req.body?.revision && req.body.revision !== timer.revision()) return res.status(409).json({ error: 'The timer changed. Refresh and retry.' });
    if (!timer.close(req.actor)) return res.status(409).json({ error: 'Release emergency hold first.', code: 'held' });
    res.json({ ok: true });
  });

  const publicRoutes = new Set(['GET /api/auth/status', 'POST /api/auth/setup', 'POST /api/auth/login',
    'POST /api/auth/planning-center/start', 'POST /api/auth/planning-center/finish', 'POST /api/pairing/start', 'POST /api/pairing/finish',
    'POST /api/tv-display/enroll', 'GET /api/tv-display/snapshot']);
  const dispatch = request => handle(request, false);
  // The kiosk app's own window. It needs no session, like the local screen on
  // a Linux kiosk, and never travels over the network.
  const dispatchLocal = ({ method, path, body, query }) => desktop
    ? handle({ method, path, body, query, peer: 'local', headers: { 'content-type': 'application/json' } }, true)
    : Promise.resolve(response(403, { error: 'This kiosk has no settings window.' }));
  async function handle({ method, path, headers = {}, body, peer, via, query = {} }, local) {
    const key = `${method} ${path}`;
    if (headers.origin) return response(403, { error: 'Use the Service Timer app.' });
    if (method !== 'GET' && method !== 'DELETE' && !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) return response(415, { error: 'Expected JSON.' });
    const route = routes.get(key);
    if (!route) return response(404, { error: 'Unknown kiosk route.' });
    const req = { method, path: path.slice(4), headers, body, peer, query, local,
      via: local ? 'local' : via === 'bluetooth' ? via : 'network' };
    req.actor = local ? { username: 'This kiosk', role: 'admin', local: true } : auth.getSession(auth.sessionToken(req), scope);
    const result = response(200, {});
    const res = { status(code) { result.status = code; return this; }, set(name, value) { result.headers[name] = value; return this; },
      setHeader(name, value) { return this.set(name, value); }, json(value) { result.body = value; return this; } };
    try {
      if (!publicRoutes.has(key) && !device?.network.allows(key, req)) {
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

  // Only a kiosk with its own screen calls display(). Linux may have none.
  const reachable = () => device?.network.addresses() || addresses;
  function snapshot({ local }) {
    const network = local && device?.network.screen() || null;
    return displaySnapshot({ timer, setup, pairing, location: { addresses: local ? addresses : reachable(), fingerprint }, network, setupRequired: !config.admin,
      // A TV that asks for this has reached the kiosk over the network.
      offline: local && !demo && (network ? network.offline : !addresses.length),
      pcoConnected, organization: demo ? 'Demo auditorium' : config.organization, localSignIn: local && desktop,
      // TVs that follow a Linux kiosk may be its only screens, so they show the pairing symbols too.
      prompts: local || !!linux });
  }
  function display(current) {
    addresses = current;
    return snapshot({ local: true });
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
  return { dispatch, dispatchLocal, display, demoAction, refresh: async () => { if (!demo) await setup.credential(); await pcoStatus(); }, tick: async () => { await device?.tick(); },
    watch: async () => { await device?.network.watch(); }, pcoStatus };
}

module.exports = { createHost };
