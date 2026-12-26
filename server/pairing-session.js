'use strict';

// The emoji check that pairs another phone with a kiosk that already has an
// administrator. Shared by computers and TVs. The symbols come from the kiosk's
// certificate and one random number from each side. The phone first sends a
// hash of its number and reveals it only after it has the kiosk's, so neither
// side, nor a device between them, can choose what the symbols will be.
//   newId()          random URL-safe base64 of 32 bytes
//   challenge(text)  URL-safe base64 SHA-256, without padding
//   symbols(seed)    the platform's symbols for its certificate and this seed
const TTL = 30000;
const base64 = url => url.replace(/-/g, '+').replace(/_/g, '/') + '=';

function createPairing({ now = Date.now, newId, challenge, symbols }) {
  let current = null;
  let nextAllowed = 0;
  let qrUntil = 0;
  const attempts = [];
  const live = () => {
    if (current && current.until <= now()) current = null;
    return current;
  };

  function start(req, res) {
    const time = now();
    const commit = req.body?.commit;
    if (typeof commit !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(commit)) {
      return res.status(400).json({ error: 'Update the Service Timer app to pair this phone.' });
    }
    if (live()) return res.status(409).json({ error: 'Another phone is pairing. Try again in 30 seconds.' });
    while (attempts.length && attempts[0] <= time - 120000) attempts.shift();
    if (time < nextAllowed || attempts.length >= 5) {
      return res.status(429).json({ error: 'Please wait before pairing again.' });
    }
    attempts.push(time);
    nextAllowed = time + 4000;
    current = { id: newId(), until: time + TTL, commit, nonce: base64(newId()), emojis: null, shown: false };
    res.json({ id: current.id, nonce: current.nonce, ttl: TTL });
  }

  function reveal(req, res) {
    if (!live() || current.id !== req.body?.id || current.emojis) {
      return res.status(409).json({ error: 'Pairing expired. Select the kiosk again.' });
    }
    const { nonce } = req.body;
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(nonce) || challenge(nonce) !== current.commit) {
      current = null;
      return res.status(400).json({ error: 'Pairing failed. Select the kiosk again.' });
    }
    try { current.emojis = symbols(base64(challenge(`${current.nonce}.${nonce}`))); }
    catch {
      current = null;
      return res.status(503).json({ error: 'The kiosk cannot read its display certificate.' });
    }
    res.json({ ok: true });
  }

  function finish(req, res) {
    if (!live() || current.id !== req.body?.id) {
      return res.status(409).json({ error: 'Pairing expired. Select the kiosk again.' });
    }
    const { shown } = current;
    current = null;
    if (req.body.confirm === true && !shown) {
      return res.status(409).json({ error: 'Waiting for the TV. Check the display and try again.' });
    }
    res.json({ ok: true });
  }

  return {
    start,
    reveal,
    finish,
    // Only a trusted screen calls this. Reading the symbols marks them shown.
    display() {
      if (!live()?.emojis) return {};
      current.shown = true;
      return { emojis: current.emojis, ttl: current.until - now() };
    },
    showQr() { qrUntil = now() + 60000; },
    qrTtl: () => Math.max(0, qrUntil - now()),
  };
}

module.exports = { createPairing };
