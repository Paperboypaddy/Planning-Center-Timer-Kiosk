'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_TEMPLATE = '/timer.html?tv';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaults() {
  return {
    urlTemplate: DEFAULT_TEMPLATE,
    activeServiceId: null,
    services: [],
    // Global defaults applied to every service when selected:
    //   defaultDisplayType    - PCO live-controller layout ("" = leave as-is)
    //   defaultTheme          - "light" | "dark" | null (leave as-is)
    //   defaultCountdownMode  - how the countdown ends ("" = leave as-is)
    defaultDisplayType: null,
    defaultTheme: null,
    defaultCountdownMode: null,
    // TV (HDMI-CEC) behavior: auto-on before the next service/rehearsal time,
    // leadMinutes before. reboot.cron is a 5-field cron expression for the
    // daily reboot (null = off).
    tv: { autoOn: false, leadMinutes: 30 },
    reboot: { cron: null },
    // Admin account (created from the panel's first-run setup screen).
    admin: { username: null, passwordHash: null },
    // The original admin remains the recovery/management account.
    operators: [],
    nativeDisplays: [],
    // Software updates: also offer pre-release (beta) builds.
    update: { includePrereleases: false },
    // Optional Planning Center API credentials (personal access token, or
    // "<app_id>:<secret>"). Never exposed back through the API; the effective
    // key is env KIOSK_PCO_API_KEY first, then this.
    pco: { apiKey: null },
  };
}

// Merge persisted data over defaults, cleaning up anything malformed so a
// hand-edited config file can never crash the server.
function normalize(data) {
  const cfg = clone(defaults());
  if (!data || typeof data !== 'object') return cfg;

  if (typeof data.urlTemplate === 'string' && data.urlTemplate.trim()) {
    cfg.urlTemplate = data.urlTemplate.trim();
  }

  if (Array.isArray(data.services)) {
    cfg.services = data.services
      .filter((s) => s && typeof s.serviceId === 'string' && s.serviceId.trim())
      .map((s) => ({
        id: typeof s.id === 'string' && s.id ? s.id : crypto.randomUUID(),
        name: (typeof s.name === 'string' && s.name.trim()) || s.serviceId.trim(),
        serviceId: s.serviceId.trim(),
        displayType: typeof s.displayType === 'string' ? s.displayType.trim() : '',
        countdownMode: typeof s.countdownMode === 'string' ? s.countdownMode.trim() : '',
        serviceTypeId: typeof s.serviceTypeId === 'string' && s.serviceTypeId ? s.serviceTypeId : null,
      }));
  }

  const active = cfg.services.find((s) => s.id === data.activeServiceId);
  cfg.activeServiceId = active ? active.id : null;

  cfg.defaultDisplayType = (typeof data.defaultDisplayType === 'string' && data.defaultDisplayType) || null;
  cfg.defaultTheme = data.defaultTheme === 'light' || data.defaultTheme === 'dark' ? data.defaultTheme : null;
  cfg.defaultCountdownMode = (typeof data.defaultCountdownMode === 'string' && data.defaultCountdownMode) || null;

  cfg.tv = {
    autoOn: !!(data.tv && data.tv.autoOn),
    leadMinutes:
      data.tv && typeof data.tv.leadMinutes === 'number' && data.tv.leadMinutes >= 0 ? data.tv.leadMinutes : 30,
  };
  // Reboot cron. Backwards-compatible with the old "HH:MM" daily `at` field.
  let rebootCron = data.reboot && typeof data.reboot.cron === 'string' ? data.reboot.cron : null;
  if (!rebootCron && data.reboot && typeof data.reboot.at === 'string' && /^\d{2}:\d{2}$/.test(data.reboot.at)) {
    rebootCron = `${Number(data.reboot.at.slice(3))} ${Number(data.reboot.at.slice(0, 2))} * * *`;
  }
  cfg.reboot = { cron: rebootCron };
  cfg.admin = {
    username: data.admin && typeof data.admin.username === 'string' && data.admin.username ? data.admin.username : null,
    passwordHash: data.admin && typeof data.admin.passwordHash === 'string' && data.admin.passwordHash ? data.admin.passwordHash : null,
  };
  if (Array.isArray(data.operators)) {
    const names = new Set([cfg.admin.username]);
    for (const account of data.operators) {
      if (cfg.operators.length >= 100) break;
      if (!account || typeof account.username !== 'string' ||
          typeof account.passwordHash !== 'string' ||
          !['admin', 'operator', 'viewer'].includes(account.role)) continue;
      const username = account.username.trim();
      if (!username || username.length > 80 || names.has(username) || !account.passwordHash) continue;
      names.add(username);
      cfg.operators.push({ username, passwordHash: account.passwordHash, role: account.role });
    }
  }
  if (Array.isArray(data.nativeDisplays)) cfg.nativeDisplays = data.nativeDisplays.filter(d =>
    d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.tokenHash === 'string' && /^[a-f0-9]{64}$/.test(d.tokenHash))
    .slice(0, 20).map(({ id, name, tokenHash }) => ({ id, name, tokenHash }));
  cfg.update = { includePrereleases: !!(data.update && data.update.includePrereleases) };

  if (data.pco && typeof data.pco === 'object') {
    cfg.pco = {
      apiKey: typeof data.pco.apiKey === 'string' && data.pco.apiKey ? data.pco.apiKey : null,
    };
  }
  return cfg;
}

function loadConfig(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return normalize(data);
  } catch {
    return clone(defaults());
  }
}

function saveConfig(filePath, config) {
  const tmp = `${filePath}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n');
  // The config holds the PCO API key and the admin bcrypt hash, so keep it
  // owner-readable only (the control-server user). Best-effort on Windows,
  // where chmod is not meaningful.
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    /* Windows / filesystems without POSIX perms */
  }
  fs.renameSync(tmp, filePath);
}

module.exports = { DEFAULT_TEMPLATE, defaults, loadConfig, saveConfig, normalize };
