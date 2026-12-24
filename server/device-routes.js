'use strict';

// Routes for the computer the kiosk runs on: power, Wi-Fi, updates, the reboot
// schedule and the administrator password. TVs manage these in their own OS.
const { spawn } = require('child_process');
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
const { createSession, hashPassword, requestIsSecure, revokeSessions, setSessionCookie, verifyPassword } = require('./auth');

// Update progress is deliberately PUBLIC: applying an update restarts the
// control server, which wipes the in-memory sessions, and the panel must still
// be able to poll the progress bar after that. It only reveals update state
// (version / percent / message), nothing sensitive.
function mountUpdateProgress(app, { configPath }) {
  app.get('/api/update/progress', (req, res) => {
    res.json(readUpdateState(updateStatePath(configPath)));
  });
}

function mountDevice(app, { config, configPath, persist, adminConfigured, authScope, version, cec, wifi, pi, responseSignal,
  logger = console, updatePlatform = process.platform, spawnUpdater = spawn }) {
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
        hint: 'On this platform, download the latest release and install it over this one.',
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
}

module.exports = { mountDevice, mountUpdateProgress };
