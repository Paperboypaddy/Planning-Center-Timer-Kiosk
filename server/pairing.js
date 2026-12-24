'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { createPairing } = require('./pairing-session');

// Keep the ordered alphabet and byte selection in sync with KioskClient.
const alphabet = Array.from('🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕');
function symbols(cert, nonce) {
  const hash = crypto.createHash('sha256').update(cert.raw).update(nonce).digest();
  const pool = alphabet.slice();
  return Array.from(hash.subarray(0, 5), byte => pool.splice(byte % pool.length, 1)[0]).join(' ');
}

// The computer adapter: reads the certificate its HTTPS proxy serves and finds
// the LAN addresses a phone can reach. The session logic is shared with TVs.
function mountPairing(app, { now = Date.now, file } = {}) {
  const readCert = () => new crypto.X509Certificate(fs.readFileSync(file || process.env.KIOSK_CERT || '/etc/caddy/kiosk-cert.pem'));
  const pairing = createPairing({ now, newId: crypto.randomUUID, issue() {
    const nonce = crypto.randomBytes(32);
    return { nonce: nonce.toString('base64'), emojis: symbols(readCert(), nonce) };
  } });

  // No credentials and no timer access. Only the screen can read the symbols.
  app.use('/api/pairing', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.post('/api/pairing/start', (req, res) => {
    if (!req.is('application/json') || req.headers.origin) return res.sendStatus(403);
    pairing.start(req, res);
  });
  app.post('/api/pairing/finish', pairing.finish);

  // Null until the certificate and a network address are available.
  function location() {
    try {
      const fingerprint = crypto.createHash('sha256').update(readCert().raw).digest('base64');
      const configuredPort = Number(process.env.KIOSK_PANEL_PORT || 443);
      const port = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 443;
      const hosts = Object.values(os.networkInterfaces()).flat().filter(entry => entry && !entry.internal && entry.family === 'IPv4').map(entry => entry.address);
      if (!hosts.length) return null;
      const hostname = (process.env.KIOSK_PANEL_HOST || os.hostname()).toLowerCase();
      if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(hostname)) hosts.unshift(hostname.endsWith('.local') || hostname.includes('.') ? hostname : hostname + '.local');
      return { fingerprint, addresses: [...new Set(hosts)].slice(0, 5).map(host => `https://${host}:${port}`) };
    } catch { return null; }
  }
  return { ...pairing, location };
}
module.exports = { mountPairing, symbols };
