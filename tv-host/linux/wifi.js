'use strict';

const { randomBytes } = require('node:crypto');

// Wi-Fi through NetworkManager, on a Raspberry Pi only. The app builds every
// command itself; this module names the command and reads its output. A password
// goes to NetworkManager and is never saved, logged or returned.
const PROFILE = 'ServiceTimer-FirstRun'; // Also in linux/src/commands.rs.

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

function createWifi({ run, supported }) {
  const unsupported = { ok: false, error: 'Wi-Fi settings are not available on this computer.' };
  return {
    supported,
    async networks() {
      if (!supported) return unsupported;
      const result = await run('wifi-list');
      if (!result.ok) return { ok: false, error: result.error || 'Could not look for networks.' };
      return { ok: true, networks: rows(result.out).filter(([, ssid]) => ssid).map(([inUse, ssid, signal, security]) =>
        ({ inUse: inUse === '*', ssid, signal: Number(signal) || 0, security: security || '--' })) };
    },
    async status() {
      if (!supported) return { supported: false, connectedSsid: null };
      const result = await run('wifi-current');
      return { supported: true, connectedSsid: rows(result.out).find(([inUse]) => inUse === '*')?.[1] || null };
    },
    async connect(ssid, password) {
      if (!supported) return unsupported;
      const result = await run('wifi-connect', { ssid, password });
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

// The setup hotspot, on a prepared Pi that asked for it. `marker` survives a
// restart between creating the administrator and joining the venue's Wi-Fi. It
// holds no secret.
function createHotspot({ run, wifi, marker, enabled, claimed }) {
  let network = null, switching = false;
  const remove = () => run('hotspot-stop');
  const clear = () => { network = null; marker.clear(); };

  async function start() {
    if (!enabled || !wifi.supported || (claimed() && !marker.exists())) return;
    const devices = await run('wifi-devices');
    if (!devices.ok) return;
    const list = rows(devices.out);
    const previous = list.some(([type, , name]) => type === 'wifi' && name === PROFILE);
    if (list.some(([type, state, name]) => ['wifi', 'ethernet'].includes(type) && state === 'connected' && name !== PROFILE)) {
      if (marker.exists()) { await remove(); clear(); }
      return;
    }
    if (!previous && !list.some(([type, state]) => type === 'wifi' && state === 'disconnected')) return;
    if (marker.exists()) await remove();
    marker.set();
    const ssid = 'ServiceTimer-' + randomBytes(4).toString('hex');
    const password = randomBytes(12).toString('hex');
    if (!(await run('hotspot-start', { ssid, password })).ok) return;
    if (!(await run('hotspot-manual')).ok) { await remove(); return; }
    network = { ssid, qr: `WIFI:T:WPA;S:${ssid};P:${password};;` };
  }

  function handover(ssid, password) {
    if (switching || !network || ssid === network.ssid) return false;
    switching = true;
    // Answer the phone over the pinned connection before Wi-Fi drops.
    void (async () => {
      try {
        await run('sleep', { ms: 1500 });
        await remove();
        network = null;
        if ((await wifi.connect(ssid, password)).ok) clear();
        else await start();
      } catch { network = null; }
      finally { switching = false; }
    })();
    return true;
  }
  return { start, handover, active: () => !!network || switching, screen: () => switching ? { switching: true } : network };
}

module.exports = { createHotspot, createWifi, parseFields, sanitizeError, validNetwork };
