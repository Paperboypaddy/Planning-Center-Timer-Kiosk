'use strict';

// The emoji check that pairs another phone with a kiosk that already has an
// administrator. Shared by computers and TVs; `issue` supplies the platform's
// random nonce and the symbols derived from its certificate.
const TTL = 30000;

function createPairing({ now = Date.now, newId, issue }) {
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
    if (live()) return res.status(409).json({ error: 'Another phone is pairing. Try again in 30 seconds.' });
    while (attempts.length && attempts[0] <= time - 120000) attempts.shift();
    if (time < nextAllowed || attempts.length >= 5) {
      return res.status(429).json({ error: 'Please wait before pairing again.' });
    }
    let issued;
    try { issued = issue(); }
    catch { return res.status(503).json({ error: 'The kiosk cannot read its display certificate.' }); }
    attempts.push(time);
    nextAllowed = time + 4000;
    current = { id: newId(), until: time + TTL, emojis: issued.emojis, shown: false };
    res.json({ id: current.id, nonce: issued.nonce, ttl: TTL });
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
    finish,
    // Only a trusted screen calls this. Reading the symbols marks them shown.
    display() {
      if (!live()) return {};
      current.shown = true;
      return { emojis: current.emojis, ttl: current.until - now() };
    },
    showQr() { qrUntil = now() + 60000; },
    qrTtl: () => Math.max(0, qrUntil - now()),
  };
}

module.exports = { createPairing };
