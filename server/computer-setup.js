'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { createSetup, SetupError, OAUTH_BASE } = require('./kiosk-setup');

function credentialFile(configPath, safeStorage) {
  const file = configPath + '.pco-credentials';
  let cached;
  function load() {
    if (cached !== undefined) return cached;
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (error) { if (error.code === 'ENOENT') { cached = null; return null; } throw error; }
    cached = JSON.parse(safeStorage ? safeStorage.decryptString(bytes) : bytes.toString('utf8'));
    return cached;
  }
  return {
    load,
    save(record) {
      const data = JSON.stringify(record);
      const bytes = safeStorage ? safeStorage.encryptString(data) : Buffer.from(data);
      const tmp = file + '.' + crypto.randomUUID();
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(tmp, file);
        cached = record;
      } finally { fs.rmSync(tmp, { force: true }); }
    },
    clear() { fs.rmSync(file, { force: true }); cached = null; },
  };
}

async function form(path, values) {
  const response = await fetch(OAUTH_BASE + '/' + path, {
    method: 'POST', body: new URLSearchParams(values), redirect: 'error',
    headers: { Accept: 'application/json',
      'User-Agent': 'planningcenter-timer-kiosk (https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk)' },
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const invalid = result?.error === 'invalid_grant';
    throw new SetupError(502, 'Planning Center could not complete sign-in.', invalid ? 'invalid_grant' : undefined);
  }
  return result;
}

function computerSetup({ configPath, admin, safeStorage, now = Date.now, tokens = {
  exchange: values => form('token', values), refresh: values => form('token', values),
  revoke: values => form('revoke', values),
} }) {
  const storage = credentialFile(configPath, safeStorage);
  const setup = createSetup({ storage, admin, tokens, now,
    randomToken: () => crypto.randomBytes(32).toString('base64url'),
    challenge: value => crypto.createHash('sha256').update(value).digest('base64url'),
    equal(a, b) {
      const left = Buffer.from(a), right = Buffer.from(b);
      return left.length === right.length && crypto.timingSafeEqual(left, right);
    },
  });
  return { ...setup, connected() {
    try { return setup.isCurrent(storage.load()); } catch { return false; }
  } };
}

function route(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(await handler(req)); }
    catch (err) {
      if (err instanceof SetupError) return res.status(err.status).json({ error: err.message });
      res.status(502).json({ error: 'Could not complete kiosk setup. Check the connection and local storage.' });
    }
  };
}

module.exports = { computerSetup, route };
