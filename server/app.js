'use strict';

// The Linux host: Express, files on disk and the
// local screen. Accounts, pairing, Planning Center and the timer come from the
// modules shared with the Android TV and Apple TV hosts.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const express = require('express');

const auth = require('./auth');
const cecModule = require('./cec');
const { computerSetup } = require('./computer-setup');
const { saveConfig } = require('./config');
const { mountDevice, mountUpdateProgress } = require('./device-routes');
const { displaySnapshot } = require('./display-view');
const { guard, mountAuth, mountOperators, mountPlanningCenter, mountServices } = require('./host-routes');
const { SetupError } = require('./kiosk-setup');
const { listPlanTimes, resolveServiceTypeId } = require('./pco');
const { canApplyUpdate } = require('./update');
const wifiModule = require('./wifi');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SCREEN_TIMEOUT = 5000;

// The request body may finish before the client receives a response.
function responseSignal(res) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

function createApp({
  config, configPath, logger = console,
  cec = cecModule, wifi = wifiModule, runScheduler = false,
  rebootFn = null, version = require('../package.json').version,
  updatePlatform = process.platform, spawnUpdater, piOptions = {}, setupOptions = {},
}) {
  const now = setupOptions.now || Date.now;
  const authScope = crypto.randomUUID();
  config.operators ||= [];
  config.nativeDisplays ||= [];
  const adminConfigured = () => !!config.admin?.passwordHash;
  const findService = id => config.services.find(service => service.id === id);

  function persist() {
    try {
      saveConfig(configPath, config);
      return true;
    } catch (err) {
      logger.error(`[config] save failed: ${err.message}`);
      return false;
    }
  }
  // Apply changes only when they reach the disk.
  function save(changes) {
    const previous = Object.fromEntries(Object.keys(changes).map(key => [key, config[key]]));
    Object.assign(config, changes);
    if (persist()) return;
    Object.assign(config, previous);
    throw new SetupError(500, 'Could not save the kiosk settings.');
  }

  const church = { get: () => config.church || null, set: value => save({ church: value }) };
  const setup = computerSetup({ ...setupOptions, configPath, church,
    admin: {
      configured: adminConfigured,
      async create(username, password) {
        const passwordHash = await auth.hashPassword(password);
        if (adminConfigured()) throw new SetupError(409, 'An administrator already exists.');
        save({ admin: { username, passwordHash } });
        return { username, role: 'admin' };
      },
    } });

  // Kiosks set up before Planning Center sign-in may still hold an API key. It
  // keeps them running until someone signs in, and is then forgotten.
  const legacyKey = () => process.env.KIOSK_PCO_API_KEY || config.pco?.apiKey || '';
  const credential = async () => await setup.credential() || legacyKey();

  const app = express();
  app.set('trust proxy', 1); // trust the TLS-terminating proxy (Caddy) for Secure cookies
  app.use(express.json());

  // One page for every computer screen. Older links keep working.
  app.get('/kiosk', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'kiosk.html')));
  app.get('/nowplaying', (req, res) => res.redirect('/kiosk'));
  app.get('/timer.html', (req, res) => res.redirect('tv' in req.query ? '/kiosk' : '/#timer'));
  app.use(express.static(PUBLIC_DIR));

  const pi = require('./pi-setup').piSetup({ wifi, configPath, claimed: adminConfigured, ...piOptions });
  const pairing = require('./pairing').mountPairing(app, { now });
  let screenSeen = -Infinity;
  const connected = () => now() - screenSeen < SCREEN_TIMEOUT || displays.connected();

  // What a kiosk screen shows. `local` is the screen attached to this computer.
  function screen(local, prompts = true) {
    return displaySnapshot({ timer, setup, pairing, location: pairing.location(), wifi: pi.screen(),
      setupRequired: !adminConfigured(), pcoConnected: setup.connected(), organization: config.organization,
      localSignIn: local, prompts });
  }
  const displays = require('./native-display').nativeDisplays(app, {
    store: { list: () => config.nativeDisplays, save: nativeDisplays => save({ nativeDisplays }) },
    secure: auth.requestIsSecure, trusted: auth.isLocalRequest,
    fingerprint: () => crypto.createHash('sha256')
      .update(new crypto.X509Certificate(fs.readFileSync(process.env.KIOSK_CERT || '/etc/caddy/kiosk-cert.pem')).raw).digest('hex'),
    address: () => pairing.location()?.addresses[0] || null,
    qrTtl: pairing.qrTtl, screen: () => screen(false), now,
  });

  const host = {
    accounts: {
      admin: () => adminConfigured() ? { ...config.admin, role: 'admin' } : null,
      operators: () => config.operators,
      save,
    },
    sessions: {
      current: req => auth.getSession(auth.sessionToken(req), authScope),
      issue: (req, res, account) => auth.setSessionCookie(res,
        auth.createSession(account.username, { role: account.role, person: account.person, scope: authScope }), auth.requestIsSecure(req)),
      end(req, res) {
        if (this.current(req)) auth.destroySession(auth.sessionToken(req));
        auth.clearSessionCookie(res);
      },
      revoke: username => auth.revokeSessions(username, authScope),
      revokePeople: () => auth.revokePeople(authScope),
    },
    peer: auth.clientAddress,
    trusted: auth.isLocalRequest,
    setup,
    church,
    fingerprint: () => pairing.location()?.fingerprint || null,
    credential,
    legacyKey,
    services: { list: () => config.services, save: services => save({ services }) },
    organization: { get: () => config.organization, set: organization => save({ organization }) },
    signal: (req, res) => responseSignal(res),
    newId: crypto.randomUUID,
    onConnected() { if (config.pco?.apiKey) save({ pco: { apiKey: null } }); },
  };

  mountAuth(app, host);
  mountUpdateProgress(app, { configPath });

  // Planning Center returns the browser of someone signing in on this computer
  // here. The one-time state proves that this kiosk started the sign-in.
  app.get('/api/pco/oauth/callback', async (req, res) => {
    let result = 'error';
    if (!auth.isLoopback(auth.clientAddress(req)) || !auth.hasLocalHost(req)) return res.sendStatus(403);
    try {
      if (req.query.error === 'access_denied') result = 'cancelled';
      else { await planningCenter.finishLocal(req.query); result = 'connected'; }
    } catch (error) {
      logger.warn(`[setup] local sign-in did not finish: ${error instanceof SetupError ? error.message : 'connection failed'}`);
    }
    res.set('Cache-Control', 'no-store').redirect('/signed-in.html#' + result);
  });

  // Everything else under /api requires a session. The kiosk's own screen is
  // allowed without one, so it works before anyone has signed in.
  app.use('/api', (req, res, next) => { req.authScope = authScope; next(); }, auth.requireAuth, auth.requireRole);
  displays.mountAdmin();
  app.post('/api/pairing/showqr', (req, res) => { pairing.showQr(); res.json({ ok: true, ttl: 60000 }); });
  mountOperators(app, host);
  const planningCenter = mountPlanningCenter(app, host);

  const timer = require('./timer')(app, { configPath, findService, pcoApiKey: credential, connected,
    activate(id) {
      config.activeServiceId = id;
      persist();
    },
  });

  // Pairing codes appear only on the screen itself, never in a remote browser.
  app.get('/api/display', (req, res) => {
    const local = auth.isLocalRequest(req);
    if (local) screenSeen = now();
    const { locator, wifi: hotspot, symbols, ...rest } = screen(local, local);
    res.set('Cache-Control', 'no-store').json(local
      ? { ...rest, locator, wifi: hotspot, symbols, platform: process.platform, local }
      : { ...rest, view: { ...rest.view, qr: null }, local });
  });

  app.get('/api/state', (req, res) => res.json({
    activeServiceId: timer.active() ? config.activeServiceId : null,
    services: config.services,
    kiosk: { connected: connected() },
    pco: { configured: setup.connected() || !!legacyKey(), connected: setup.connected(),
      organization: setup.connected() ? config.organization : null, ...(legacyKey() && !setup.connected() && { legacyKey: true }) },
    tv: { available: cec.isAvailable(), autoOn: config.tv.autoOn, leadMinutes: config.tv.leadMinutes },
    reboot: { cron: config.reboot.cron },
    platform: { os: process.platform },
    local: auth.isLocalRequest(req),
    wifi: { supported: wifi.isAvailable(), ...(pi.active() && { setupHotspot: true }) },
    adminConfigured: adminConfigured(),
    version,
    capabilities: { pcoOAuth: 1, productionSuite: 1, exactDuration: true, roles: true, hold: true, cues: true, history: true, planPreview: true },
    updatePrereleases: config.update.includePrereleases,
    canApplyUpdate: canApplyUpdate(process.env, updatePlatform),
  }));
  app.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: connected() } }));

  mountDevice(app, { config, configPath, persist, adminConfigured, authScope, version, cec, wifi, pi, responseSignal,
    logger, updatePlatform, spawnUpdater });

  app.post('/api/services', (req, res) => {
    const body = req.body || {};
    const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
    if (!serviceId) return res.status(400).json({ error: 'serviceId is required' });
    const service = {
      id: crypto.randomUUID(),
      name: (typeof body.name === 'string' && body.name.trim()) || serviceId,
      serviceId,
      serviceTypeId: null,
    };
    config.services.push(service);
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    // Backfill the service type id (needed for the auto-on scheduler) in the
    // background when a Planning Center credential is configured.
    credential()
        .then(apiKey => apiKey && resolveServiceTypeId(service.serviceId, { apiKey }))
        .then((st) => {
          if (st && !service.serviceTypeId) {
            service.serviceTypeId = st;
            persist();
          }
        })
        .catch(() => {});
    res.status(201).json({ service });
  });

  app.put('/api/services/:id', (req, res) => {
    const service = findService(req.params.id);
    if (!service) return res.status(404).json({ error: 'service not found' });
    const body = req.body || {};
    if (body.serviceId !== undefined) {
      const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
      if (!serviceId) return res.status(400).json({ error: 'serviceId cannot be empty' });
      service.serviceId = serviceId;
    }
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      service.name = name || service.serviceId;
    }
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    res.json({ service });
  });

  mountServices(app, { ...host, unload(service, actor) {
    if (config.activeServiceId !== service.id) return true;
    if (!timer.close(actor, 'deleted')) return false;
    config.activeServiceId = null;
    return true;
  } });

  app.post('/api/deselect', (req, res) => {
    if (req.body?.revision && req.body.revision !== timer.revision()) return res.status(409).json({ error: 'The timer changed. Review the current item and try again.' });
    if (!timer.close(req.actor)) return res.status(409).json({ error: 'Release the emergency hold first.', code: 'held' });
    config.activeServiceId = null;
    persist();
    res.json({ ok: true, activeServiceId: null });
  });

  // --- Background scheduler (auto-on + daily reboot) ---
  let scheduler = null;
  if (runScheduler) {
    const { createScheduler } = require('./scheduler');
    scheduler = createScheduler({
      config,
      persist,
      pco: { listPlanTimes, resolveServiceTypeId },
      cec,
      apiKey: credential,
      maintainCredentials: () => setup.connected() && setup.credential(),
      logger,
      rebootFn,
    });
    scheduler.start();
  }

  return { app, config, scheduler, pi };
}

module.exports = { createApp };
