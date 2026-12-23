'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

// Opt-in on a provisioned Pi only. A marker allows a restart between claiming
// the administrator and joining the destination network. It contains no secrets.
function piSetup({ wifi, configPath, enabled, claimed, delay = setTimeout }) {
  const marker = configPath + '.wifi-pending';
  const profile = 'ServiceTimer-FirstRun';
  let network = null, switching = false;
  const remove = () => wifi.nmcli(['connection', 'delete', 'id', profile]);
  const clear = () => { network = null; fs.rmSync(marker, { force: true }); };

  async function start() {
    if (!enabled || !wifi.isAvailable() || (claimed() && !fs.existsSync(marker))) return;
    const devices = await wifi.nmcli(['-t', '-f', 'TYPE,STATE,CONNECTION', 'device', 'status']);
    if (!devices.ok) return;
    const rows = devices.out.split('\n').map(line => line.split(':'));
    const previous = rows.some(([type, state, name]) => type === 'wifi' && name === profile);
    if (rows.some(([type, state, name]) =>
      ['wifi', 'ethernet'].includes(type) && state === 'connected' && name !== profile)) {
      if (fs.existsSync(marker)) { await remove(); clear(); }
      return;
    }
    if (!previous && !rows.some(([type, state]) => type === 'wifi' && state === 'disconnected')) return;
    if (fs.existsSync(marker)) await remove();
    fs.writeFileSync(marker, 'pending\n', { mode: 0o600 });
    const ssid = 'ServiceTimer-' + crypto.randomBytes(4).toString('hex');
    const password = crypto.randomBytes(12).toString('hex');
    const created = await wifi.nmcli(['device', 'wifi', 'hotspot', 'con-name', profile,
      'ssid', ssid, 'password', password]);
    if (!created.ok) return;
    const manual = await wifi.nmcli(['connection', 'modify', profile, 'connection.autoconnect', 'no']);
    if (!manual.ok) { await remove(); return; }
    network = { ssid, qr: 'WIFI:T:WPA;S:' + ssid + ';P:' + password + ';;' };
  }

  function handover(ssid, password) {
    if (switching || !network || ssid === network.ssid) return false;
    switching = true;
    // Acknowledge the command over the pinned session before dropping Wi-Fi.
    delay(async () => {
      try {
        await remove();
        network = null;
        const result = await wifi.connectNetwork(ssid, password);
        if (result.ok) clear();
        else await start();
      } catch { network = null; }
      finally { switching = false; }
    }, 1500);
    return true;
  }
  return { start, handover, active: () => !!network || switching,
    screen: () => switching ? { switching: true } : network };
}

module.exports = { piSetup };
