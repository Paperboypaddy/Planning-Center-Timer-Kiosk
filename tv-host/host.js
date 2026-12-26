'use strict';

const { createSetup, SetupError } = require('../server/kiosk-setup');
const { mountAuth, mountOperators, mountPlanningCenter, mountServices } = require('../server/host-routes');
const { nativeDisplays } = require('../server/native-display');
const { createPairing } = require('../server/pairing-session');
const { localizeError } = require('../server/language');
const { displaySnapshot } = require('../server/display-view');
const { mountControl } = require('../server/timer-control');
const mountTimer = require('../server/timer');
const pco = require('../server/pco');
const auth = require('../server/auth');
const sampleSunday = { id: 'sample-sunday', serviceId: '12', serviceTypeId: '1', name: 'Demo service · Sample Sunday' };

// HTTP transport belongs to the native platform. The host is driven by one
// serialized runtime; only dispatch is exposed to LAN requests. The native app
// calls display() directly so no uncredentialed display route is needed.
// `desktop` kiosks also have a settings window, which calls dispatchLocal().
// `linux` adds what a Linux kiosk manages itself (see linux/index.js).
function createHost({ store, credentials, tokens, randomToken, challenge, equal, fingerprint, symbols, now = Date.now, elapsedMs = now, fingerprintHex, configPath, cueHttp, demo = false, desktop = false, linux = null }) {
  let config = store.load() || { admin: null, operators: [], services: [] };
  if (demo) config = { ...config, services: [sampleSunday] };
  const routes = new Map();
  const scope = { elapsedMs };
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
    async credential() {
      if (demo) return 'synthetic-demo';
      const token = await setup.credential();
      // Previews, loads and the Linux scheduler can discover a lost grant
      // without a /pco request. Check storage before changing the screen.
      if (!token && pcoConnected) await pcoStatus();
      return token || host.legacyKey() || null;
    },
    onConnected() { if (config.pco?.apiKey) save({ ...config, pco: { apiKey: null } }); },
    services: { list: () => config.services, save: services => save({ ...config, services }) },
    organization: { get: () => config.organization, set: organization => save({ ...config, organization }) },
    signal: () => AbortSignal.timeout(20000),
    newId: randomToken,
  };
  const pairing = createPairing({ now: elapsedMs, newId: randomToken, challenge, symbols });
  const localActor = { username: 'This kiosk', role: 'admin', local: true };
  const control = demo ? null : mountControl(api, {
    now: elapsedMs, newId: randomToken, scope, enabled: () => config.singleController === true,
    setEnabled: singleController => save({ ...config, singleController }),
  });
  const timer = mountTimer(api, { configPath, elapsedMs, control, findService: id => config.services.find(s => s.id === id),
    pcoApiKey: host.credential, connectionVersion: setup.connectionVersion, connected, activate() {},
    output: !demo && typeof cueHttp === 'function' ? {
      cueHttp, config: () => config, save: changes => save({ ...config, ...changes }),
    } : null });
  if (timer.cueTick) capabilities.cues = 1;
  mountAuth(api, host);
  mountOperators(api, host);
  // Older clients omit the revision. New confirmations carry the version
  // the operator was looking at, even across a slow import or a restart.
  function staleTimer(req, res) {
    if (req.body?.revision === undefined || req.body.revision === timer.revision()) return false;
    res.status(409).json({ error: 'The timer changed. Refresh and retry.' });
    return true;
  }
  mountServices(api, { services: host.services, staleTimer, timer });
  let addresses = [], displays;
  // Without its own screen, a Linux kiosk counts the TVs that follow it.
  function connected() { return !linux?.headless || displays.connected(); }
  if (!demo) {
    displays = nativeDisplays(api, { store: { list: () => config.nativeDisplays || [], save: displays => save({ ...config, nativeDisplays: displays }) },
      // The native listener speaks only HTTPS.
      secure: () => true, trusted: host.trusted, fingerprint: fingerprintHex, address: () => reachable()[0] || null,
      qrTtl: pairing.qrTtl, screen: language => snapshot({ local: false, language }), now: elapsedMs });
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
  api.post('/api/pairing/reveal', pairing.reveal);
  api.post('/api/pairing/finish', pairing.finish);
  api.post('/api/pairing/showqr', (req, res) => { pairing.showQr(); res.json({ ok: true, ttl: 60000 }); });
  api.get('/api/state', (req, res) => {
    const activeServiceId = timer.activeId();
    const viewer = req.actor.role === 'viewer';
    const services = viewer ? config.services.filter(service => service.id === activeServiceId) : config.services;
    res.json({ services: services.map(({ cues, ...service }) => service), adminConfigured: !!config.admin, activeServiceId, timerRevision: timer.revision(), kiosk: { connected: connected() },
      capabilities, ...(!viewer && device?.state()) });
  });
  api.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: connected() } }));
  api.get('/api/tv/status', (req, res) => res.json({ supported: true, connected: true, power: 'on' }));
  const device = linux?.mount(api, { config: () => config, save: changes => save({ ...config, ...changes }),
    credential: host.credential, connected, claimed: () => !!config.admin });
  api.post('/api/deselect', (req, res) => {
    if (staleTimer(req, res)) return;
    if (!timer.close(req.actor)) return res.status(409).json({ error: 'Release emergency hold first.', code: 'held' });
    res.json({ ok: true });
  });

  const publicRoutes = new Set(['GET /api/auth/status', 'POST /api/auth/setup', 'POST /api/auth/login', 'POST /api/auth/logout',
    'POST /api/auth/planning-center/start', 'POST /api/auth/planning-center/finish', 'POST /api/pairing/start', 'POST /api/pairing/reveal', 'POST /api/pairing/finish',
    'POST /api/tv-display/enroll', 'GET /api/tv-display/snapshot']);
  const dispatch = async request => localizeError(await handle(request, false), request.headers?.['accept-language']);
  // The kiosk app's own window. It needs no session, like the local screen on
  // a Linux kiosk, and never travels over the network.
  const dispatchLocal = async ({ method, path, body, query }) => localizeError(desktop
    ? await handle({ method, path, body, query, peer: 'local', headers: { 'content-type': 'application/json' } }, true)
    : response(403, { error: 'This kiosk has no settings window.' }), globalThis.TVNativeLanguage);
  async function handle({ method, path, headers = {}, body, peer, via, query = {} }, local) {
    const key = `${method} ${path}`;
    if (headers.origin) return response(403, { error: 'Use the Service Timer app.' });
    if (method !== 'GET' && method !== 'DELETE' && !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) return response(415, { error: 'Expected JSON.' });
    const route = routes.get(key);
    if (!route) return response(404, { error: 'Unknown kiosk route.' });
    const req = { method, path: path.slice(4), headers, body, peer, query, local,
      via: local ? 'local' : via === 'bluetooth' ? via : 'network' };
    req.actor = local ? localActor : auth.getSession(auth.sessionToken(req), scope);
    const result = response(200, {});
    const res = { status(code) { result.status = code; return this; }, set(name, value) { result.headers[name] = value; return this; },
      setHeader(name, value) { return this.set(name, value); }, json(value) { result.body = value; return this; } };
    try {
      if (!publicRoutes.has(key) && !device?.network.allows(key, req)) {
        if (!req.actor) return response(401, { error: 'Sign in first.' });
        let allowed = false;
        auth.requireRole(req, res, () => { allowed = true; });
        if (!allowed) return result;
      }
      if (control && !control.allows(req, timer.activeId())) {
        return response(409, { code: 'control_required', error: 'Take control of the timer before making this change.' });
      }
      await route(req, res);
      // Sign-in, disconnect and an expired grant all change the TV screen.
      if (!demo && req.path.startsWith('/pco/')) {
        // Status, finish and disconnect already read the native credential
        // store. Use that result for the idle screen, never across requests.
        if (result.status === 200 && typeof result.body.connected === 'boolean') pcoConnected = result.body.connected;
        else await pcoStatus().catch(() => {});
      }
      return result;
    } catch (error) {
      if (error instanceof SetupError) return response(error.status, { error: error.message, ...(error.code && { code: error.code }) });
      if (error instanceof pco.PcoError) return response(502, { error: error.message, code: error.code });
      return response(502, { error: 'Could not complete the kiosk request.' });
    }
  }

  // Only a kiosk with its own screen calls display(). Linux may have none.
  const reachable = () => device?.network.addresses() || addresses;
  const ownLocation = { get addresses() { return addresses; }, fingerprint };
  const remoteLocation = { get addresses() { return reachable(); }, fingerprint };
  function snapshot({ local, language }) {
    const network = local && device?.network.screen() || null;
    const location = local ? ownLocation : config.admin ? remoteLocation : null;
    return displaySnapshot({ language, timer, setup, pairing, location, network, setupRequired: !config.admin,
      // A TV that asks for this has reached the kiosk over the network.
      offline: local && !demo && (network ? network.offline : !addresses.length),
      pcoConnected, organization: demo ? 'Demo auditorium' : config.organization, localSignIn: local && desktop,
      // A TV following a computer kiosk can show the phone pairing symbols too.
      prompts: local || desktop || !!linux });
  }
  function display(current) {
    addresses = current;
    return snapshot({ local: true, language: globalThis.TVNativeLanguage });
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
    if (action === 'load') {
      // A phone may have started a rehearsal since the TV last showed Load sample.
      if (timer.active()) return { status: 409 };
      const saved = config.services.find(service => service.serviceId === sampleSunday.serviceId);
      if (!saved) host.services.save([...config.services, sampleSunday]);
      return invoke('POST', { action: 'load', id: saved?.id ?? sampleSunday.id, revision: timer.revision() });
    }
    if (!timer.active()) return { status: 409 };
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
  // A headless kiosk can lose every screen. Keep its saved deadline current
  // even when there are no snapshot requests before the next restart.
  async function tick() {
    timer.syncClock();
    await device?.tick();
  }
  async function refresh() {
    timer.syncClock();
    if (!demo) await setup.credential();
    await pcoStatus();
  }
  return { dispatch, dispatchLocal, display, demoAction, cueTick: timer.cueTick, refresh, tick,
    watch: async () => { await device?.network.watch(); }, pcoStatus };
}

module.exports = { createHost };
