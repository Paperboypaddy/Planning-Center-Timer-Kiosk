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
  let missed = false;
  const unsupported = { ok: false, error: 'Wi-Fi settings are not available on this computer.' };
  async function profiles() {
    const { ok, out } = await run('wifi-saved');
    if (!ok) return [];
    return rows(out).filter(([id, type, name]) => id && type === '802-11-wireless' && name && name !== PROFILE)
      .map(([id, , name]) => ({ id, name }));
  }

  async function tidyProfiles(profile, ssid, connected) {
    const saved = await profiles();
    const added = saved.filter(item => item.name === profile);
    if (added.length !== 1) return;
    if (!connected) return run('wifi-forget', { id: added[0].id });
    // A connection can succeed before NetworkManager can read back its
    // profile. Keep the old credentials until the replacement is confirmed.
    const matches = async ({ id }) => {
      const { ok, out } = await run('wifi-ssid', { id });
      const values = rows(out);
      return ok && values.length === 1 && values[0].length === 1 && values[0][0] === ssid;
    };
    if (saved.length === 1 || !await matches(added[0])) return;
    // Each lookup starts nmcli. Bound the number of processes even on a
    // computer with hundreds of saved networks, and delete one at a time.
    const previous = saved.filter(item => item.id !== added[0].id);
    for (let i = 0; i < previous.length; i += 4) {
      const group = previous.slice(i, i + 4);
      const same = await Promise.all(group.map(matches));
      for (const [index, { id }] of group.entries()) if (same[index]) await run('wifi-forget', { id });
    }
  }
  return {
    supported: () => device !== null,
    device: () => device,
    // A failed delete usually just means the temporary profile is already gone.
    // Its address alone cannot distinguish it from the building's Wi-Fi.
    async hotspotDevice() {
      if (!enabled) return null;
      return rows((await run('wifi-devices')).out).find(([type, state, name]) =>
        type === 'wifi' && /^connected/.test(state) && name === PROFILE)?.[3] ?? null;
    },
    // Finds the Wi-Fi, and says whether Wi-Fi or Ethernet is connected.
    async look() {
      if (!enabled) return false;
      const result = await run('wifi-devices');
      // A single timeout must not take the setup hotspot away from a phone.
      // A successful empty list still means the adapter is gone.
      if (!result.ok) {
        if (missed) device = null;
        missed = true;
        return false;
      }
      missed = false;
      const list = rows(result.out);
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
      await tidyProfiles(profile, ssid, result.ok);
      return result.ok ? { ok: true } : { ok: false, error: sanitizeError(result.error, password) || 'Could not connect.' };
    },
  };
}

// Match network() in linux/src/host/commands.rs before a phone gets a 202
// and loses the setup hotspot. The command limits are in UTF-8 bytes.
function validArgument(value, limit) {
  if (typeof value !== 'string' || value.length > limit || /^-|[\0-\x1f\x7f-\x9f]/.test(value)) return false;
  try {
    return encodeURIComponent(value).replace(/%../g, '.').length <= limit;
  } catch { return false; } // An unpaired UTF-16 surrogate.
}

function validNetwork(ssid, password) {
  return validArgument(ssid, 32) && !!ssid.trim() && validArgument(password, 128);
}

module.exports = { createWifi, parseFields, sanitizeError, validNetwork };
