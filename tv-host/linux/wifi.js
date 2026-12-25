'use strict';

// Wi-Fi through NetworkManager. The app builds every command itself; this module
// names the command and reads its output. A password goes to NetworkManager and
// is never saved, logged or returned.
const { randomBytes } = require('node:crypto');

const PROFILE = 'ServiceTimer-FirstRun'; // Our own hotspot. Also in linux/src/host/commands.rs.

// nmcli -t separates fields with ':' and escapes ':' and '\' inside a value.
function parseFields(line) {
  const fields = [''];
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\' && i + 1 < line.length) fields[fields.length - 1] += line[i += 1];
    else if (line[i] === ':') fields.push('');
    else fields[fields.length - 1] += line[i];
  }
  return fields;
}
const rows = out => String(out || '').split('\n').filter(line => line.trim()).map(parseFields);

function sanitizeError(message, secret) {
  return secret ? String(message || '').split(secret).join('***') : String(message || '');
}

function createWifi({ run, enabled }) {
  let device = null; // Only a Wi-Fi that NetworkManager runs.
  const unsupported = { ok: false, error: 'Wi-Fi settings are not available on this computer.' };
  const profiles = async () => rows((await run('wifi-saved')).out)
    .filter(([, type, name]) => type === '802-11-wireless' && name !== PROFILE).map(([id, , name]) => ({ id, name }));
  return {
    supported: () => device !== null,
    device: () => device,
    // Finds the Wi-Fi, and says whether Wi-Fi or Ethernet is connected.
    async look() {
      if (!enabled) return false;
      const list = rows((await run('wifi-devices')).out);
      device = list.find(([type, state]) => type === 'wifi' && !['unmanaged', 'unavailable'].includes(state))?.[3] ?? null;
      return list.some(([type, state, name]) => ['wifi', 'ethernet'].includes(type) && /^connected/.test(state) && name !== PROFILE);
    },
    knowsNetworks: async () => (await profiles()).length > 0,
    async networks() {
      if (device === null) return unsupported;
      const result = await run('wifi-list');
      if (!result.ok) return { ok: false, error: result.error || 'Could not look for networks.' };
      return { ok: true, networks: rows(result.out).filter(([, ssid]) => ssid).map(([inUse, ssid, signal, security]) =>
        ({ inUse: inUse === '*', ssid, signal: Number(signal) || 0, security: security || '--' })) };
    },
    async status() {
      if (device === null) return { supported: false, connectedSsid: null };
      const result = await run('wifi-current');
      return { supported: true, connectedSsid: rows(result.out).find(([inUse]) => inUse === '*')?.[1] || null };
    },
    async connect(ssid, password) {
      if (device === null) return unsupported;
      // Always a new profile: nmcli would write this password into the one it
      // has, and a typo would lose a network that works.
      const profile = `${ssid} ${randomBytes(4).toString('hex')}`;
      const result = await run('wifi-connect', { ssid, password, profile });
      // Only the profile that works stays.
      for (const { id, name } of await profiles()) {
        const remove = result.ok ? name !== profile && rows((await run('wifi-ssid', { id })).out)[0]?.[0] === ssid : name === profile;
        if (remove) await run('wifi-forget', { id });
      }
      return result.ok ? { ok: true } : { ok: false, error: sanitizeError(result.error, password) || 'Could not connect.' };
    },
  };
}

function validNetwork(ssid, password) {
  if (typeof ssid !== 'string' || !ssid.trim() || typeof password !== 'string' || password.length > 128) return false;
  // A network name is at most 32 bytes of UTF-8.
  const bytes = encodeURIComponent(ssid.replace(/[\uD800-\uDFFF]/g, 'xx')).replace(/%../g, '.').length;
  return bytes <= 32 && !/[\0-\x1f\x7f]/.test(ssid + password);
}

module.exports = { createWifi, parseFields, sanitizeError, validNetwork };
