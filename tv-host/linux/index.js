'use strict';

// What only a Linux kiosk manages itself: TV power over HDMI, Wi-Fi, the
// restart schedule and updates. Every other kiosk leaves these to its own OS.
const pco = require('../../server/pco');
const { cronFromTime, parseCron } = require('./cron');
const { normalize } = require('./config');
const { createScheduler } = require('./scheduler');
const { getUpdateInfo, readProgress, releasesUrl } = require('./update');
const { createHotspot, createWifi, validNetwork } = require('./wifi');

// call(method, args) answers at once. run(command, args) starts one of the
// app's fixed commands and resolves with { ok, out, error }.
function createLinux({ call, run, now = Date.now }) {
  const info = call('device', {});
  const wifi = createWifi({ run, supported: info.wifi });
  const file = name => ({
    exists: () => call('exists', { name }),
    set: () => call('writeText', { name, text: 'pending\n' }),
    clear: () => call('remove', { name }),
  });
  async function power(command) {
    if (!info.cec) return { ok: false, error: 'Install cec-client to control the TV.' };
    const result = await run('tv', { command });
    return result.ok ? result : { ok: false, error: result.error || 'The TV did not answer.' };
  }

  function mount(api, { config, save, credential, claimed }) {
    const hotspot = createHotspot({ run, wifi, marker: file('host.wifi'), enabled: info.hotspot, claimed });
    const scheduler = createScheduler({ config, saveServices: services => save({ services }), pco, credential, now,
      powerOn: () => power('on'), reboot: async () => { if (info.canReboot) await run('reboot'); } });
    const updates = () => getUpdateInfo({ repo: info.updateRepo, version: info.version, includePrereleases: config().update.includePrereleases });

    api.post('/api/settings', (req, res) => {
      const { tvAutoOn, tvLeadMinutes, rebootCron, updatePrereleases } = req.body || {};
      const { tv, reboot, update } = config();
      const next = { tv: { ...tv }, reboot: { ...reboot }, update: { ...update } };
      if (tvAutoOn !== undefined) next.tv.autoOn = !!tvAutoOn;
      if (tvLeadMinutes !== undefined) {
        if (!Number.isInteger(tvLeadMinutes) || tvLeadMinutes < 0 || tvLeadMinutes > 600) return res.status(400).json({ error: 'Choose 0 to 600 minutes.' });
        next.tv.leadMinutes = tvLeadMinutes;
      }
      if (rebootCron !== undefined) {
        const cron = rebootCron === null ? null : cronFromTime(rebootCron) || String(rebootCron).trim();
        if (cron !== null && !parseCron(cron)) return res.status(400).json({ error: 'Enter a time, or a cron expression with five fields.' });
        next.reboot.cron = cron;
      }
      if (updatePrereleases !== undefined) next.update.includePrereleases = !!updatePrereleases;
      save(next);
      res.json({ tvAutoOn: next.tv.autoOn, tvLeadMinutes: next.tv.leadMinutes, rebootCron: next.reboot.cron, updatePrereleases: next.update.includePrereleases });
    });

    api.get('/api/tv/status', async (req, res) => {
      const result = info.cec ? await power('status') : null;
      res.json({ supported: info.cec, available: info.cec, connected: true,
        power: /power status:\s*(on|standby)/i.exec(result?.out || '')?.[1].toLowerCase() || null, error: result?.error || null });
    });
    for (const command of ['on', 'off']) api.post('/api/tv/' + command, async (req, res) => {
      const { ok, error } = await power(command);
      if (!ok) return res.status(502).json({ error });
      res.json({ ok: true });
    });

    api.get('/api/wifi/status', async (req, res) => res.json(await wifi.status()));
    api.get('/api/wifi/networks', async (req, res) => {
      const { ok, networks, error } = await wifi.networks();
      if (!ok) return res.status(502).json({ error });
      res.json({ supported: true, networks });
    });
    api.post('/api/wifi/connect', async (req, res) => {
      const { ssid, password = '' } = req.body || {};
      if (!validNetwork(ssid, password)) return res.status(400).json({ error: 'Enter a valid Wi-Fi name and password.' });
      const { ok, error } = await wifi.connect(ssid, password);
      if (!ok) return res.status(502).json({ error });
      res.json({ ok: true });
    });
    // From a phone that joined the setup hotspot.
    api.post('/api/wifi/handover', (req, res) => {
      const { ssid, password = '' } = req.body || {};
      if (!validNetwork(ssid, password)) return res.status(400).json({ error: 'Enter a valid Wi-Fi name and password.' });
      if (!claimed() || !hotspot.handover(ssid, password)) return res.status(409).json({ error: 'The setup hotspot is unavailable or busy.' });
      res.status(202).json({ accepted: true });
    });

    api.get('/api/update/status', async (req, res) => {
      try { res.json({ ...await updates(), canApplyUpdate: info.canUpdate }); }
      catch { res.status(502).json({ error: 'Could not check for updates. Check the internet connection.' }); }
    });
    api.get('/api/update/progress', (req, res) => res.json(readProgress(call('exists', { name: 'host.update' }) ? call('readText', { name: 'host.update' }) : '')));
    api.post('/api/update', async (req, res) => {
      if (!info.canUpdate) return res.status(409).json({ error: 'Install this update the way you installed Service Timer.', releaseUrl: releasesUrl(info.updateRepo) });
      let offer;
      try { offer = await updates(); }
      catch { return res.status(502).json({ error: 'Could not check for updates. Check the internet connection.' }); }
      if (!offer.updateAvailable) return res.status(409).json({ error: 'This is the newest version.' });
      const { ok } = await run('update', { version: offer.latestVersion });
      if (!ok) return res.status(502).json({ error: 'The update did not start.' });
      res.json({ ok: true, version: offer.latestVersion });
    });

    // A network needs a moment after start-up before a hotspot makes sense.
    if (info.hotspot) void run('sleep', { ms: 30000 }).then(hotspot.start).catch(() => {});

    return {
      tick: scheduler.tick,
      screen: hotspot.screen,
      state: () => ({
        version: info.version,
        tv: { available: info.cec, ...config().tv },
        reboot: { supported: info.canReboot, ...config().reboot },
        wifi: { supported: wifi.supported, ...(hotspot.active() && { setupHotspot: true }) },
        updatePrereleases: config().update.includePrereleases,
        canApplyUpdate: info.canUpdate,
      }),
    };
  }
  return { normalize, mount, headless: info.headless, legacyKey: info.legacyKey };
}

module.exports = { createLinux };
