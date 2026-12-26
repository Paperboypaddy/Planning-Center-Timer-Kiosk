'use strict';
const crypto = require('node:crypto');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');

// TVs that follow this kiosk's timer. Shared by every host. A display token
// authorizes only a projected snapshot, never operator actions.
//   store        list(), save(displays) (throws)
//   secure(req)  arrived over HTTPS; trusted(req) is this machine's own window
//   fingerprint()  hex SHA-256 of the kiosk certificate (may throw)
function nativeDisplays(app, { store, secure: isSecure, trusted, fingerprint, address, qrTtl, screen, now = Date.now }) {
  const pending = new Map();
  const seen = new Map();
  const maxDisplays = 20;
  let cachedLocator, cachedRows;
  // Native apps draw the QR themselves from these rows.
  function qrRows(locator) {
    if (!locator) return null;
    if (locator !== cachedLocator) {
      const code = require('./vendor/qrcode-generator')(0, 'M');
      code.addData(locator);
      code.make();
      cachedRows = Array.from({ length: code.getModuleCount() }, (_, y) =>
        Array.from({ length: code.getModuleCount() }, (_, x) => code.isDark(y, x) ? '1' : '0').join(''));
      cachedLocator = locator;
    }
    return { rows: cachedRows, ttl: qrTtl() || 60000 };
  }
  const prune = () => {
    const at = now();
    for (const [code, entry] of pending) if (entry.until <= at) pending.delete(code);
    for (const [id, time] of seen) if (time + 10000 <= at) seen.delete(id);
  };
  const secure = next => (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isSecure(req)) return res.status(403).json({ error: 'HTTPS is required.' });
    return next(req, res);
  };
  // The settings window on this computer never crosses the network.
  const secureOrLocal = next => (req, res) => trusted(req) ? next(req, res) : secure(next)(req, res);
  function save(displays, res, message) {
    try { store.save(displays); return true; }
    catch { res.status(500).json({ error: message }); return false; }
  }
  app.post('/api/tv-display/enroll', secure((req, res) => {
    prune();
    if (req.headers.origin || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return res.status(403).json({ error: 'Use the TV app.' });
    const code = typeof req.body?.code === 'string' ? req.body.code.toLowerCase().replace(/\s|-/g, '') : '';
    if (!/^[a-f0-9]{20}$/.test(code)) return res.status(400).json({ error: 'Enter the setup code.' });
    const key = digest(code);
    const entry = pending.get(key);
    if (!entry) return res.status(401).json({ error: 'Setup code expired or invalid.' });
    if (store.list().length >= maxDisplays) return res.status(409).json({ error: 'Display limit reached.' });
    const token = crypto.randomBytes(32).toString('hex');
    const id = crypto.randomUUID();
    if (!save([...store.list(), { id, name: entry.name, tokenHash: digest(token) }], res, 'Could not save display.')) return;
    pending.delete(key);
    res.json({ id, token, name: entry.name });
  }));
  app.get('/api/tv-display/snapshot', secure((req, res) => {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    // Digest crosses the native bridge. Do it once per poll, irrespective
    // of how many TVs are enrolled, and always consult the current list.
    const tokenHash = token && digest(token);
    const display = tokenHash && store.list().find(d => d.tokenHash === tokenHash);
    if (!display) return res.status(401).json({ error: 'Display enrollment required.' });
    prune();
    seen.set(display.id, now());
    const { locator, network, symbols, symbolsTtl, ...snapshot } = screen(req.headers['accept-language']);
    res.json({ ...snapshot, pairing: symbols ? { emojis: symbols, ttl: symbolsTtl } : {}, qr: qrRows(locator), display: display.name });
  }));
  return {
    connected() { prune(); return seen.size > 0; },
    mountAdmin() {
      app.get('/api/displays', secureOrLocal((req, res) => {
        prune();
        res.json({ displays: store.list().map(({ id, name }) => ({ id, name, connected: seen.has(id) })) });
      }));
      app.post('/api/displays/enroll', secureOrLocal((req, res) => {
        prune();
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        if (!name || name.length > 80) return res.status(400).json({ error: 'Enter a display name.' });
        if (pending.size >= maxDisplays || store.list().length >= maxDisplays) return res.status(409).json({ error: 'Display limit reached.' });
        let pin;
        try { pin = fingerprint(); } catch { return res.status(503).json({ error: 'Server certificate unavailable.' }); }
        const code = crypto.randomBytes(10).toString('hex');
        pending.set(digest(code), { name, until: now() + 300000 });
        res.json({ code, fingerprint: pin, ttl: 300000, address: address() });
      }));
      app.post('/api/displays/revoke', secureOrLocal((req, res) => {
        const id = req.body?.id;
        const remaining = store.list().filter(d => d.id !== id);
        if (remaining.length === store.list().length) return res.status(404).json({ error: 'Display not found.' });
        if (!save(remaining, res, 'Could not revoke display.')) return;
        seen.delete(id);
        res.json({ ok: true });
      }));
    },
  };
}
module.exports = { nativeDisplays };
