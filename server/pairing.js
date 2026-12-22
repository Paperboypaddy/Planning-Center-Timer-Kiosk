'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { isLoopback, clientAddress } = require('./auth');

// Keep the ordered alphabet and byte selection in sync with KioskClient.
const alphabet = Array.from('🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕');
function symbols(cert, nonce) {
  const hash = crypto.createHash('sha256').update(cert.raw).update(nonce).digest();
  const pool = alphabet.slice();
  return Array.from(hash.subarray(0, 5), byte => pool.splice(byte % pool.length, 1)[0]).join(' ');
}

function mountPairing(app, { now = Date.now, file } = {}) {
  let current = null;
  let nextAllowed = 0;
  const attempts = [];
  const local = req => isLoopback(clientAddress(req));
  app.use('/api/pairing', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (current && current.until <= now()) current = null;
    next();
  });

  // No credentials and no timer access. Only the TV can read the symbols.
  app.post('/api/pairing/start', (req, res) => {
    if (!req.is('application/json') || req.headers.origin) return res.sendStatus(403);
    const time = now();
    if (current) return res.status(409).json({ error: 'Another phone is pairing. Try again in 30 seconds.' });
    while (attempts.length && attempts[0] <= time - 120000) attempts.shift();
    if (time < nextAllowed || attempts.length >= 5)
      return res.status(429).json({ error: 'Please wait before pairing again.' });
    let cert;
    try {
      cert = new crypto.X509Certificate(fs.readFileSync(file || process.env.KIOSK_CERT || '/etc/caddy/kiosk-cert.pem'));
    } catch {
      return res.status(503).json({ error: 'The kiosk cannot read its display certificate.' });
    }
    const nonce = crypto.randomBytes(32);
    attempts.push(time);
    nextAllowed = time + 4000;
    current = { id: crypto.randomUUID(), until: time + 30000, emojis: symbols(cert, nonce), shown: false };
    res.json({ id: current.id, nonce: nonce.toString('base64'), ttl: 30000 });
  });

  app.get('/api/pairing/display', (req, res) => {
    if (!local(req)) return res.sendStatus(403);
    if (!current) return res.json({});
    current.shown = true;
    res.json({ emojis: current.emojis, ttl: current.until - now() });
  });

  app.post('/api/pairing/finish', (req, res) => {
    if (!current || current.id !== req.body?.id)
      return res.status(409).json({ error: 'Pairing expired. Select the kiosk again.' });
    const shown = current.shown;
    current = null;
    if (req.body.confirm === true && !shown)
      return res.status(409).json({ error: 'Waiting for the TV. Check the display and try again.' });
    res.json({ ok: true });
  });
}
module.exports = { mountPairing, symbols };
