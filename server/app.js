'use strict';

const { computerSetup, route } = require('./computer-setup');
const { SetupError, validPassword } = require('./kiosk-setup');
const crypto = require('crypto');
const path = require('path');

const express = require('express');
const { spawn } = require('child_process');

const { saveConfig } = require('./config');
const { organizationName, listPlans, listPlanGroups, listPlanTimes, resolveServiceTypeId, PcoError } = require('./pco');
const { DISPLAY_TYPES, THEMES, COUNTDOWN_MODES } = require('./kiosk');
const { CronExpressionParser } = require('cron-parser');
const {
  canApplyUpdate,
  getUpdateInfo,
  readUpdateState,
  releasesUrl,
  updateScriptPath,
  updateStatePath,
  writeUpdateState,
} = require('./update');
const {
  clearLoginFailures,
  clientAddress,
  createSession,
  destroySession,
  getSession,
  hashPassword,
  isLoopback,
  loginLockedOut,
  loginRetryAfter,
  parseCookies,
  recordLoginFailure,
  requestIsSecure,
  requireAuth,
  requireRole,
  revokeSessions,
  ROLES,
  sessionToken,
  setSessionCookie,
  clearSessionCookie,
  verifyPassword,
} = require('./auth');
const cecModule = require('./cec');
const wifiModule = require('./wifi');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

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
  config, kiosk, configPath, idleUrl, logger = console,
  cec = cecModule, wifi = wifiModule, runScheduler = false, nativeOnly = false,
  rebootFn = null, version = require('../package.json').version,
  updatePlatform = process.platform, spawnUpdater = spawn, piOptions = {}, setupOptions = {},
}) {
  kiosk.idleUrl = idleUrl || `http://127.0.0.1:3001/nowplaying`;
  const authScope = crypto.randomUUID();
  config.operators ||= [];
  const sessionFor = req => getSession(sessionToken(req), authScope);
  const accountFor = username => username === config.admin?.username && config.admin?.passwordHash
    ? { ...config.admin, role: 'admin' }
    : config.operators.find(account => account.username === username);
  const publicAccount = ({ username, role }) => ({ username, role });

  function persist() {
    try {
      saveConfig(configPath, config);
      return true;
    } catch (err) {
      logger.error(`[config] save failed: ${err.message}`);
      return false;
    }
  }

  function syncKiosk() {
    const url = timer.active() ? timer.url : kiosk.idleUrl;
    if (nativeOnly || (!kiosk.connected && displays.connected())) return Promise.resolve();
    return kiosk.navigate(url).catch((err) => {
      logger.error(`[kiosk] sync failed: ${err.message}`);
    });
  }

  kiosk.on('connect', () => {
    syncKiosk();
  });

  const pi = require('./pi-setup').piSetup({ wifi, configPath, claimed: adminConfigured, ...piOptions });
  let organization = null;
  function state() {
    return {
      urlTemplate: config.urlTemplate,
      activeServiceId: timer.active() ? config.activeServiceId : null,
      services: config.services,
      kiosk: { connected: kiosk.connected || displays.connected(), idleUrl: kiosk.idleUrl },
      pco: { configured: !!legacyKey() || setup.connected(), viaEnv: !!process.env.KIOSK_PCO_API_KEY,
        ...(!legacyKey() && setup.connected() && { oauth: true, organization }) },
      displayTypes: DISPLAY_TYPES,
      themes: THEMES,
      countdownModes: COUNTDOWN_MODES,
      defaultDisplayType: config.defaultDisplayType,
      defaultTheme: config.defaultTheme,
      defaultCountdownMode: config.defaultCountdownMode,
      tv: { available: cec.isAvailable(), autoOn: config.tv.autoOn, leadMinutes: config.tv.leadMinutes },
      reboot: { cron: config.reboot.cron },
      platform: { os: process.platform },
      wifi: { supported: wifi.isAvailable(), ...(pi.active() && { setupHotspot: true }) },
      adminConfigured: adminConfigured(),
      version,
      capabilities: { pcoOAuth: legacyKey() ? 0 : 1, productionSuite: 1, exactDuration: true, roles: true, hold: true, cues: true, history: true, planPreview: true },
      updatePrereleases: config.update.includePrereleases,
      canApplyUpdate: canApplyUpdate(process.env, updatePlatform),
    };
  }

  function findService(id) {
    return config.services.find((s) => s.id === id);
  }

  // Effective PCO credentials: env var wins, then the GUI-saved config value.
  function legacyKey() {
    return process.env.KIOSK_PCO_API_KEY || (config.pco && config.pco.apiKey) || '';
  }

  function adminConfigured() {
    return !!(config.admin && config.admin.passwordHash);
  }

  function handlePcoError(err, res) {
    if (err instanceof PcoError) {
      const status = err.code === 'unauthorized' ? 401 : err.code === 'rate_limited' ? 429 : 502;
      return res.status(status).json({ error: err.message, code: err.code });
    }
    logger.error(`[pco] request failed: ${err.message}`);
    res.status(502).json({ error: `Planning Center request failed: ${err.message}` });
  }

  const app = express();
  app.set('trust proxy', 1); // trust the TLS-terminating proxy (Caddy) for Secure cookies
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  async function saveAdmin(username, password) {
    const passwordHash = await hashPassword(password);
    if (adminConfigured()) throw new SetupError(409, 'An admin account already exists.');
    const previous = config.admin;
    config.admin = { username, passwordHash };
    if (!persist()) {
      config.admin = previous;
      throw new SetupError(500, 'Failed to save config.');
    }
  }
  const setup = computerSetup({ ...setupOptions, configPath,
    admin: { configured: adminConfigured, create: saveAdmin } });
  const pcoApiKey = async () => legacyKey() || await setup.credential();
  const pairing = require('./pairing').mountPairing(app, { setup, pi, now: setupOptions.now });
  const displays = require('./native-display').nativeDisplays(app, { config, persist, pairing, snapshot: () => timer.displaySnapshot() });

  // --- Authentication (cookie sessions; first-run admin setup) ---
  app.get('/api/auth/status', (req, res) => {
    const session = sessionFor(req);
    res.json({ authenticated: !!session, setupRequired: !adminConfigured(),
      ...(!adminConfigured() && !isLoopback(clientAddress(req)) && { setupTokenRequired: true }),
      ...(session && { account: publicAccount(session) }) });
  });

  // First-run only: create the admin account.
  app.post('/api/auth/setup', async (req, res) => {
    const ip = clientAddress(req);
    if (!isLoopback(ip) && loginLockedOut(ip)) {
      return res
        .status(429)
        .set('Retry-After', String(loginRetryAfter(ip)))
        .json({ error: 'too many attempts; try again shortly' });
    }
    if (adminConfigured()) return res.status(400).json({ error: 'an admin account already exists' });
    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || username.length > 80) return res.status(400).json({ error: 'username must be between 1 and 80 characters' });
    if (!validPassword(password)) return res.status(400).json({ error: 'Use at least 8 characters and at most 72 UTF-8 bytes.' });
    try {
      if (isLoopback(ip)) await saveAdmin(username, password);
      else await setup.createAdmin({ username, password, setupToken: body.setupToken });
    } catch (err) {
      if (err instanceof SetupError) return res.status(err.status).json({ error: err.message });
      return res.status(500).json({ error: 'Could not create administrator.' });
    }
    clearLoginFailures(ip);
    setSessionCookie(res, createSession(username, { role: 'admin', scope: authScope }), requestIsSecure(req));
    res.json({ ok: true, authenticated: true, setupRequired: false, account: { username, role: 'admin' } });
  });

  app.post('/api/auth/login', async (req, res) => {
    const ip = clientAddress(req);
    if (!isLoopback(ip) && loginLockedOut(ip)) {
      return res
        .status(429)
        .set('Retry-After', String(loginRetryAfter(ip)))
        .json({ error: 'too many failed login attempts; try again shortly' });
    }
    if (!adminConfigured()) return res.status(400).json({ error: 'no admin account yet; set one up first' });
    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const account = accountFor(username);
    if (!account || !(await verifyPassword(password, account.passwordHash)) ||
        accountFor(username)?.passwordHash !== account.passwordHash || accountFor(username)?.role !== account.role) {
      if (!isLoopback(ip)) recordLoginFailure(ip);
      return res.status(401).json({ error: 'invalid username or password' });
    }
    clearLoginFailures(ip);
    setSessionCookie(res, createSession(username, { role: account.role, scope: authScope }), requestIsSecure(req));
    res.json({ ok: true, account: publicAccount(account) });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (sessionFor(req)) destroySession(sessionToken(req));
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Update progress is deliberately PUBLIC: applying an update restarts the
  // control server, which wipes the in-memory sessions — the panel must still
  // be able to poll the progress bar after that. It only reveals update state
  // (version / percent / message), nothing sensitive.
  app.get('/api/update/progress', (req, res) => {
    res.json(readUpdateState(updateStatePath(configPath)));
  });

  // Everything else under /api requires a session (loopback is always allowed,
  // so the kiosk window and local control keep working without a login).
  app.use('/api', (req, res, next) => { req.authScope = authScope; next(); }, requireAuth, requireRole);
  displays.mountAdmin();
  app.post('/api/pairing/showqr', (req, res) => { pairing.showQr(); res.json({ ok: true, ttl: 60000 }); });

  app.get('/api/operators', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ accounts: [
      ...(adminConfigured() ? [{ username: config.admin.username, role: 'admin', primary: true }] : []),
      ...config.operators.map(publicAccount),
    ] });
  });
  app.post('/api/operators', async (req, res) => {
    const { username: raw, role, password } = req.body || {};
    const username = typeof raw === 'string' ? raw.trim() : '';
    if (!username || username.length > 80 || !ROLES.includes(role) || username === config.admin?.username) {
      return res.status(400).json({ error: 'Enter a unique username and an account role.' });
    }
    const existing = config.operators.find(account => account.username === username);
    if (!existing && config.operators.length >= 100) return res.status(400).json({ error: 'Account limit reached.' });
    if ((!existing || password !== undefined) && (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72)) {
      return res.status(400).json({ error: 'Password must be at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    const passwordHash = password === undefined ? existing.passwordHash : await hashPassword(password);
    const current = config.operators.find(account => account.username === username);
    if (current !== existing || username === config.admin?.username || (!existing && config.operators.length >= 100)) {
      return res.status(409).json({ error: 'Accounts changed. Refresh and try again.' });
    }
    const account = { username, role, passwordHash };
    const previous = config.operators;
    config.operators = existing ? previous.map(item => item === existing ? account : item) : [...previous, account];
    if (!persist()) {
      config.operators = previous;
      return res.status(500).json({ error: 'failed to save config' });
    }
    revokeSessions(username, authScope);
    res.json({ account: publicAccount(account) });
  });
  app.post('/api/operators/remove', (req, res) => {
    const username = req.body?.username;
    if (!config.operators.some(account => account.username === username)) return res.status(404).json({ error: 'Account not found.' });
    const previous = config.operators;
    config.operators = previous.filter(account => account.username !== username);
    if (!persist()) {
      config.operators = previous;
      return res.status(500).json({ error: 'failed to save config' });
    }
    revokeSessions(username, authScope);
    res.json({ ok: true });
  });

  const timer = require('./timer')(app, { configPath, findService, pcoApiKey, kiosk, nativeConnected: () => displays.connected(), nativeOnly,
    activate(id) {
      config.activeServiceId = id;
      persist();
    }
  });

  // Idle page shown on the TV while no service is selected. Served locally by
  // this same server; the kiosk browser points at it.
  app.get('/nowplaying', (req, res) => {
    res.type('html').send(renderNowPlaying());
  });

  app.get('/api/state', (req, res) => res.json(state()));
  app.get('/api/health', (req, res) => res.json({ ok: true, kiosk: { connected: kiosk.connected || displays.connected() } }));
  app.put('/api/settings', (req, res) => {
    const body = req.body || {};
    if (body.tvAutoOn !== undefined) {
      config.tv.autoOn = !!body.tvAutoOn;
    }
    if (body.tvLeadMinutes !== undefined) {
      const n = Number(body.tvLeadMinutes);
      if (!Number.isFinite(n) || n < 0 || n > 600) {
        return res.status(400).json({ error: 'tvLeadMinutes must be between 0 and 600' });
      }
      config.tv.leadMinutes = n;
    }
    // Reboot cron. Accept the old "HH:MM" rebootAt too (converted to cron).
    let rebootCron = body.rebootCron;
    if (rebootCron === undefined && body.rebootAt !== undefined) {
      rebootCron = body.rebootAt;
      if (rebootCron && /^\d{2}:\d{2}$/.test(String(rebootCron))) {
        rebootCron = `${Number(String(rebootCron).slice(3))} ${Number(String(rebootCron).slice(0, 2))} * * *`;
      }
    }
    if (rebootCron !== undefined) {
      const value = rebootCron === null ? null : String(rebootCron).trim();
      if (value !== null) {
        try {
          CronExpressionParser.parse(value);
        } catch {
          return res.status(400).json({ error: 'rebootCron must be a valid 5-field cron expression or null' });
        }
      }
      config.reboot.cron = value;
    }
    if (body.updatePrereleases !== undefined) {
      config.update.includePrereleases = !!body.updatePrereleases;
    }
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    res.json({
      urlTemplate: config.urlTemplate,
      defaultDisplayType: config.defaultDisplayType,
      defaultTheme: config.defaultTheme,
      defaultCountdownMode: config.defaultCountdownMode,
      tvAutoOn: config.tv.autoOn,
      tvLeadMinutes: config.tv.leadMinutes,
      rebootCron: config.reboot.cron,
      updatePrereleases: config.update.includePrereleases,
    });
  });

  // Change the admin password. Requires the current password, so a change is
  // possible from the panel itself (the panel is behind the session login).
  app.put('/api/panel/password', async (req, res) => {
    const body = req.body || {};
    const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const next = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!adminConfigured()) return res.status(400).json({ error: 'no admin account configured' });
    const oldHash = config.admin.passwordHash;
    if (!(await verifyPassword(current, oldHash))) {
      return res.status(401).json({ error: 'current password is incorrect' });
    }
    if (next.length < 8) {
      return res.status(400).json({ error: 'new password must be at least 8 characters' });
    }
    const updated = await hashPassword(next);
    if (config.admin.passwordHash !== oldHash) return res.status(409).json({ error: 'Password changed. Sign in and try again.' });
    config.admin.passwordHash = updated;
    if (!persist()) {
      config.admin.passwordHash = oldHash;
      return res.status(500).json({ error: 'failed to save config' });
    }
    revokeSessions(config.admin.username, authScope);
    if (req.actor?.username === config.admin.username) {
      setSessionCookie(res, createSession(config.admin.username, { role: 'admin', scope: authScope }), requestIsSecure(req));
    }
    res.json({ ok: true });
  });

  // --- Software update ---

  app.get('/api/update/status', async (req, res) => {
    try {
      const info = await getUpdateInfo({
        version,
        includePrereleases: config.update.includePrereleases,
        signal: responseSignal(res),
      });
      info.canApplyUpdate = canApplyUpdate(process.env, updatePlatform);
      if (info.updateAvailable && !info.canApplyUpdate) {
        info.note =
          info.note ||
          'A newer release exists; apply it with nixos-rebuild (or your package manager), not from the panel.';
      }
      res.json(info);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Apply the update. Linux auto-reinstalls from the latest release (a script
  // invoked via a narrow sudoers entry); other platforms show the download.
  // Immutable installs (NixOS) set KIOSK_UPDATE_SCRIPT= empty so apply is disabled.
  // Progress is tracked in a state file the panel polls via
  // GET /api/update/progress.
  app.post('/api/update', async (req, res) => {
    const script = updateScriptPath(process.env, updatePlatform);
    if (!canApplyUpdate(process.env, updatePlatform)) {
      return res.json({
        ok: false,
        hint:
          'In-app updates are not available on this install. Update via your package manager (e.g. nixos-rebuild / flake bump).',
        releaseUrl: releasesUrl(),
      });
    }
    if (updatePlatform === 'linux') {
      const stateFile = updateStatePath(configPath);
      writeUpdateState(stateFile, { state: 'starting', progress: 0, message: 'Starting update\u2026' });
      // Resolve the exact release the panel offered (honoring the prerelease
      // toggle) and pass it to the updater, so clicking "install 2026.8.5-beta"
      // actually installs that tag rather than the latest stable. Best-effort:
      // on failure the updater resolves the latest release itself.
      let target = null;
      try {
        const info = await getUpdateInfo({ version, includePrereleases: config.update.includePrereleases, signal: responseSignal(res) });
        if (info.updateAvailable && info.latestVersion) target = info.latestVersion;
      } catch {
        /* updater falls back to its own resolution */
      }
      const args = ['-n', script];
      if (target) args.push(target);
      const child = spawnUpdater('sudo', args, { detached: true, stdio: 'ignore' });
      child.on('error', (err) => {
        writeUpdateState(stateFile, { state: 'error', progress: 0, message: `could not start the update: ${err.message}` });
        logger.error(`[update] could not start update: ${err.message}`);
        res.status(502).json({ error: `could not start the update: ${err.message}`, hint: `run manually: sudo ${script}` });
      });
      child.on('spawn', () => {
        logger.log(`[update] update script started: ${script}`);
        res.json({ ok: true, message: 'update started' });
      });
    } else {
      res.json({
        ok: false,
        hint: 'On this platform, download the latest release and reinstall (Windows: replace the exe; macOS: re-run install-macos.sh).',
        releaseUrl: releasesUrl(),
      });
    }
  });

  // --- TV (HDMI-CEC) power control ---

  app.get('/api/tv/status', async (req, res) => {
    const available = cec.isAvailable();
    const status = { available };
    if (available) {
      const p = await cec.powerStatus();
      status.power = p.power;
      status.error = p.error || null;
    }
    res.json(status);
  });

  app.post('/api/tv/on', async (req, res) => {
    const r = await cec.powerOn();
    if (!r.ok) return res.status(502).json({ error: r.error || 'CEC command failed' });
    res.json({ ok: true });
  });

  app.post('/api/tv/off', async (req, res) => {
    const r = await cec.powerOff();
    if (!r.ok) return res.status(502).json({ error: r.error || 'CEC command failed' });
    res.json({ ok: true });
  });

  app.post('/api/services', (req, res) => {
    const body = req.body || {};
    const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
    if (!serviceId) return res.status(400).json({ error: 'serviceId is required' });
    const service = {
      id: crypto.randomUUID(),
      name: (typeof body.name === 'string' && body.name.trim()) || serviceId,
      serviceId,
      displayType: typeof body.displayType === 'string' ? body.displayType.trim() : '',
      countdownMode: typeof body.countdownMode === 'string' ? body.countdownMode.trim() : '',
      serviceTypeId: null,
    };
    config.services.push(service);
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    // Backfill the service type id (needed for the auto-on scheduler) in the
    // background when a Planning Center credential is configured.
    pcoApiKey()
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
    if (body.displayType !== undefined) {
      service.displayType = typeof body.displayType === 'string' ? body.displayType.trim() : '';
    }
    if (body.countdownMode !== undefined) {
      service.countdownMode = typeof body.countdownMode === 'string' ? body.countdownMode.trim() : '';
    }
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    res.json({ service });
  });

  app.delete('/api/services/:id', (req, res) => {
    const idx = config.services.findIndex((s) => s.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'service not found' });
    if (config.activeServiceId === config.services[idx].id && timer.holding()) return res.status(409).json({ error: 'Release the emergency hold first.', code: 'held' });
    const [removed] = config.services.splice(idx, 1);
    if (config.activeServiceId === removed.id) {
      timer.close(req.actor, 'deleted');
      config.activeServiceId = null;
      syncKiosk();
    }
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    res.json({ ok: true });
  });

  app.post('/api/deselect', async (req, res) => {
    if (req.body?.revision && req.body.revision !== timer.revision()) return res.status(409).json({ error: 'The timer changed. Review the current item and try again.' });
    if (!timer.close(req.actor)) return res.status(409).json({ error: 'Release the emergency hold first.', code: 'held' });
    config.activeServiceId = null;
    persist();
    try {
      if (!nativeOnly && (kiosk.connected || !displays.connected())) await kiosk.navigate(kiosk.idleUrl);
    } catch (err) {
      logger.warn(`[kiosk] deselect navigate failed: ${err.message}`);
    }
    if (timer.active()) await syncKiosk();
    res.json({ ok: true, activeServiceId: config.activeServiceId });
  });

  // --- Optional Planning Center API integration (read-only) ---

  // Never returns the key itself; only whether one is configured.
  async function pcoStatus() {
    if (legacyKey()) return { configured: true, viaEnv: !!process.env.KIOSK_PCO_API_KEY };
    return { ...await setup.status(), viaEnv: false };
  }
  function requireOAuth() {
    if (!adminConfigured()) throw new SetupError(409, 'Create the administrator first.');
    if (legacyKey()) throw new SetupError(409, 'Remove the configured API key before signing in.');
  }
  app.get('/api/pco/status', route(pcoStatus));
  app.post('/api/pco/oauth/start', route(req => {
    requireOAuth();
    return setup.start(req.actor);
  }));
  app.post('/api/pco/oauth/finish', route(async req => {
    requireOAuth();
    await setup.finish(req.actor, req.body);
    organization = null;
    try {
      organization = await organizationName({ apiKey: await setup.credential(), signal: AbortSignal.timeout(5000) });
    } catch { /* Organization name is optional for Services accounts. */ }
    return pcoStatus();
  }));
  const disconnect = route(async req => {
    await setup.disconnect(req.actor);
    organization = null;
    return pcoStatus();
  });
  app.delete('/api/pco/oauth', disconnect);
  app.post('/api/pco/oauth/disconnect', disconnect);

  // Save/clear the API key in the config file (empty string clears it).
  app.put('/api/pco/config', (req, res) => {
    const apiKey = typeof (req.body || {}).apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (apiKey && setup.connected()) return res.status(409).json({ error: 'Disconnect Planning Center on the phone first.' });
    config.pco.apiKey = apiKey || null;
    if (!persist()) return res.status(500).json({ error: 'failed to save config' });
    res.json({ configured: !!legacyKey() || setup.connected(), viaEnv: !!process.env.KIOSK_PCO_API_KEY });
  });

  app.get('/api/pco/plans', async (req, res) => {
    let apiKey;
    try { apiKey = await pcoApiKey(); }
    catch { return res.status(502).json({ error: 'Planning Center refresh failed. Try again.' }); }
    if (!apiKey) return res.status(400).json({ error: 'Sign in to Planning Center or configure an API key.' });
    try {
      const existing = new Set(config.services.map((s) => s.serviceId));
      const groups = await listPlanGroups({ apiKey, signal: responseSignal(res) });
      for (const group of groups) {
        for (const st of group.serviceTypes) {
          for (const plan of st.plans) plan.existing = existing.has(plan.id);
        }
      }
      res.json({ groups });
    } catch (err) {
      handlePcoError(err, res);
    }
  });

  // Add selected plans to the service list (dedupes by PCO plan id).
  app.post('/api/pco/import', async (req, res) => {
    let apiKey;
    try { apiKey = await pcoApiKey(); }
    catch { return res.status(502).json({ error: 'Planning Center refresh failed. Try again.' }); }
    if (!apiKey) return res.status(400).json({ error: 'Sign in to Planning Center or configure an API key.' });
    const planIds = Array.isArray((req.body || {}).planIds) ? (req.body.planIds || []).map(String) : [];
    if (!planIds.length) return res.status(400).json({ error: 'planIds is required' });
    try {
      const plans = await listPlans({ apiKey, signal: responseSignal(res) });
      const existingIds = new Set(config.services.map((s) => s.serviceId));
      const created = [];
      const skipped = [];
      for (const id of planIds) {
        if (existingIds.has(id)) {
          skipped.push({ id, reason: 'already exists' });
          continue;
        }
        const plan = plans.find((p) => p.id === id);
        if (!plan) {
          skipped.push({ id, reason: 'not found' });
          continue;
        }
        const service = {
          id: crypto.randomUUID(),
          name: `${plan.serviceTypeName} \u00b7 ${plan.shortDates || plan.sortDate || id}`,
          serviceId: id,
          displayType: '',
          countdownMode: '',
          serviceTypeId: plan.serviceTypeId || null,
        };
        config.services.push(service);
        existingIds.add(id);
        created.push(service);
      }
      if (!persist()) return res.status(500).json({ error: 'failed to save config' });
      res.json({ ok: true, created, skipped });
    } catch (err) {
      handlePcoError(err, res);
    }
  });

  // --- Wi-Fi (supported SBCs only, e.g. Raspberry Pi with NetworkManager) ---
  // The panel only shows this section when wifi.isAvailable() is true, so
  // Windows/macOS and unsupported boards never see it. Passwords go straight
  // to NetworkManager; they are never stored in config.json or logged.

  app.get('/api/wifi/status', async (req, res) => {
    try {
      res.json(await wifi.status({ signal: responseSignal(res) }));
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Rescans (a few seconds on an SBC) and returns nearby networks.
  app.get('/api/wifi/networks', async (req, res) => {
    try {
      const r = await wifi.listNetworks({ signal: responseSignal(res) });
      if (!r.ok) return res.status(502).json({ error: r.error || 'wifi scan failed' });
      res.json({ supported: true, networks: r.networks });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.post('/api/wifi/handover', (req, res) => {
    const { ssid, password = '' } = req.body || {};
    if (typeof ssid !== 'string' || !ssid.trim() || Buffer.byteLength(ssid) > 32 ||
        typeof password !== 'string' || password.length > 128 || /[\0\r\n]/.test(ssid + password))
      return res.status(400).json({ error: 'Enter a valid Wi-Fi name and password.' });
    if (!adminConfigured() || !pi.handover(ssid, password))
      return res.status(409).json({ error: 'The setup hotspot is unavailable or busy.' });
    res.status(202).json({ accepted: true });
  });

  app.post('/api/wifi/connect', async (req, res) => {
    try {
      const body = req.body || {};
      const ssid = typeof body.ssid === 'string' ? body.ssid.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const r = await wifi.connectNetwork(ssid, password);
      if (!r.ok) return res.status(502).json({ error: r.error || 'could not connect' });
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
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
      apiKey: pcoApiKey,
      maintainCredentials: () => setup.connected() && !legacyKey() && setup.credential(),
      logger,
      rebootFn,
    });
    scheduler.start();
  }

  return { app, kiosk, config, scheduler, pi };
}

function renderNowPlaying() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kiosk</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: #0d1117;
    color: #e6edf3;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 5vmin;
  }
  main { max-width: 60rem; }
  .label { font-size: 3vmin; letter-spacing: 0.35em; text-transform: uppercase; color: #7d8590; margin-bottom: 3vmin; }
  #name { font-size: 11vmin; line-height: 1.15; font-weight: 700; color: #f0f6fc; }
  #sub { margin-top: 3vmin; font-size: 4vmin; color: #7d8590; }
  body[data-setup="true"] main { margin-left: 44vmin; max-width: 50vw; }
  body[data-setup="true"] #name { font-size: 7vmin; }
  body[data-hotspot="true"] main { margin: 0 auto 43vmin; max-width: 80vw; }
  body[data-hotspot="true"] #name { font-size: 6vmin; }
  body[data-hotspot="true"] #sub { font-size: 3vmin; }
  body[data-active="true"] #name { color: #f0883e; }
</style>
</head>
<body data-active="false">
  <main>
    <p class="label">Planning Center</p>
    <h1 id="name">Waiting for a service selection&hellip;</h1>
    <p id="sub"></p>
  </main>
  <script defer src="/vendor/qrcode-generator.js"></script>
  <script defer src="/pairing.js"></script>
  <script>
    (async function tick() {
      try {
        const s = await (await fetch('/api/state')).json();
        const active = s.services.find(function (x) { return x.id === s.activeServiceId; });
        var name = document.getElementById('name');
        var sub = document.getElementById('sub');
        document.body.dataset.setup = String(!s.adminConfigured);
        if (s.wifi.setupHotspot) {
          name.textContent = 'Connect the kiosk to Wi-Fi';
          sub.textContent = 'Join the temporary network, then enter your venue Wi-Fi details in Service Timer.';
        } else if (!s.adminConfigured) {
          name.textContent = 'Set up Service Timer';
          sub.textContent = 'Get the app on the App Store or Google Play. Join the same network and scan the QR code in the app.';
          document.body.dataset.active = 'false';
        } else if (active) {
          name.textContent = active.name;
          sub.textContent = 'Selected from the control panel \u2014 switch anytime.';
          document.body.dataset.active = 'true';
        } else {
          name.textContent = 'Waiting for a service selection\u2026';
          sub.textContent = s.pco.configured
            ? [s.pco.organization, 'Connected. Choose a service on your phone.'].filter(Boolean).join(' · ')
            : 'Sign in to Planning Center on your phone.';
          document.body.dataset.active = 'false';
        }
      } catch (e) { /* control server restarting */ }
      setTimeout(tick, 5000);
    })();
  </script>
</body>
</html>
`;
}

module.exports = { createApp };
