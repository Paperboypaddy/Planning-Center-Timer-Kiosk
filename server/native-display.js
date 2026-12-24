'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const { isLocalRequest, requestIsSecure } = require('./auth');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const fingerprint = () => digest(new crypto.X509Certificate(fs.readFileSync(process.env.KIOSK_CERT || '/etc/caddy/kiosk-cert.pem')).raw);

// A display token authorizes only a projected snapshot, never operator actions.
function nativeDisplays(app, { config, persist, pairing, screen, now = Date.now }) {
  config.nativeDisplays ||= [];
  const pending = new Map();
  const seen = new Map();
  const maxDisplays = 20;
  let cachedLocator, cachedRows;
  // Native apps draw the QR themselves from these rows.
  function qrRows(locator) {
    if (!locator) return null;
    if (locator !== cachedLocator) {
      const code = require('../public/vendor/qrcode-generator')(0, 'M');
      code.addData(locator);
      code.make();
      cachedRows = Array.from({ length: code.getModuleCount() }, (_, y) =>
        Array.from({ length: code.getModuleCount() }, (_, x) => code.isDark(y, x) ? '1' : '0').join(''));
      cachedLocator = locator;
    }
    return { rows: cachedRows, ttl: pairing.qrTtl() || 60000 };
  }
  const prune = () => {
    for (const [code, entry] of pending) if (entry.until <= now()) pending.delete(code);
    for (const [id, time] of seen) if (time + 10000 <= now()) seen.delete(id);
  };
  const secure = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!requestIsSecure(req)) return res.status(403).json({ error: 'HTTPS is required.' });
    next();
  };
  // The settings window on this computer never crosses the network.
  const secureOrLocal = (req, res, next) => isLocalRequest(req) ? next() : secure(req, res, next);
  app.post('/api/tv-display/enroll', secure, (req, res) => {
    prune();
    if (req.headers.origin || !req.is('application/json')) return res.sendStatus(403);
    const code = typeof req.body?.code === 'string' ? req.body.code.toLowerCase().replace(/\s|-/g, '') : '';
    if (!/^[a-f0-9]{20}$/.test(code)) return res.status(400).json({ error: 'Enter the setup code.' });
    const entry = pending.get(digest(code));
    if (!entry) return res.status(401).json({ error: 'Setup code expired or invalid.' });
    if (config.nativeDisplays.length >= maxDisplays) return res.status(409).json({ error: 'Display limit reached.' });
    const token = crypto.randomBytes(32).toString('hex');
    const id = crypto.randomUUID();
    const previous = config.nativeDisplays;
    config.nativeDisplays = [...previous, { id, name: entry.name, tokenHash: digest(token) }];
    if (!persist()) { config.nativeDisplays = previous; return res.status(500).json({ error: 'Could not save display.' }); }
    pending.delete(digest(code));
    res.json({ id, token, name: entry.name });
  });
  app.get('/api/tv-display/snapshot', secure, (req, res) => {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    const display = token && config.nativeDisplays.find(d => d.tokenHash === digest(token));
    if (!display) return res.status(401).json({ error: 'Display enrollment required.' });
    prune();
    seen.set(display.id, now());
    const { locator, wifi, symbols, symbolsTtl, ...snapshot } = screen();
    res.json({ ...snapshot, pairing: symbols ? { emojis: symbols, ttl: symbolsTtl } : {}, qr: qrRows(locator), display: display.name });
  });
  return {
    connected() { prune(); return seen.size > 0; },
    mountAdmin() {
      app.get('/api/displays', secureOrLocal, (req, res) => {
        prune();
        res.json({ displays: config.nativeDisplays.map(({ id, name }) => ({ id, name, connected: seen.has(id) })) });
      });
      app.post('/api/displays/enroll', secureOrLocal, (req, res) => {
        prune();
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        if (!name || name.length > 80) return res.status(400).json({ error: 'Enter a display name.' });
        if (pending.size >= maxDisplays || config.nativeDisplays.length >= maxDisplays) return res.status(409).json({ error: 'Display limit reached.' });
        let pin;
        try { pin = fingerprint(); } catch { return res.status(503).json({ error: 'Server certificate unavailable.' }); }
        const code = crypto.randomBytes(10).toString('hex');
        pending.set(digest(code), { name, until: now() + 300000 });
        res.json({ code, fingerprint: pin, ttl: 300000, address: pairing.location()?.addresses[0] || null });
      });
      app.post('/api/displays/revoke', secureOrLocal, (req, res) => {
        const id = req.body?.id;
        const previous = config.nativeDisplays;
        config.nativeDisplays = previous.filter(d => d.id !== id);
        if (previous.length === config.nativeDisplays.length) return res.sendStatus(404);
        if (!persist()) { config.nativeDisplays = previous; return res.status(500).json({ error: 'Could not revoke display.' }); }
        seen.delete(id);
        res.json({ ok: true });
      });
    },
  };
}
module.exports = { nativeDisplays };
