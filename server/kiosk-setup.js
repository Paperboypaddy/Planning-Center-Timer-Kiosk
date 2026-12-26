'use strict';

// Shared setup state for computer and native TV hosts. Platform adapters supply secure
// randomness, credential storage and the HTTPS transport. Only the trusted
// TV view calls setupQr; the LAN controller exposes the other operations.
//
// The first Planning Center connection ties the kiosk to that church. `church`
// keeps { id, admins, people, newPeople } for it. Afterwards anyone in the same
// church can sign in with their own Planning Center account, with the role that an
// administrator chose for them; everyone else is refused.
const { readIdentity } = require('./identity');

const CLIENT_ID = 'fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079';
const CALLBACK = 'http://127.0.0.1:3001/api/pco/oauth/callback';
const OAUTH_BASE = 'https://api.planningcenteronline.com/oauth';
const SETUP_TTL = 3 * 60 * 1000;
const SIGN_IN_TTL = 10 * 60 * 1000;
const PEOPLE_LIMIT = 500;
const MEMBER_ATTEMPTS = 60;
const MEMBER_ATTEMPTS_PER_PEER = 3;
const REFRESH_WINDOW = 5 * 60 * 1000;
const MAX_REFRESH_AGE = 90 * 24 * 60 * 60 * 1000;

function validPassword(password) {
  if (typeof password !== 'string' || password.length > 72) return false;
  const characters = Array.from(password);
  if (characters.length < 8) return false;
  const utf8Length = characters.reduce((count, char) => {
    const value = char.codePointAt(0);
    return count + (value < 0x80 ? 1 : value < 0x800 ? 2 : value < 0x10000 ? 3 : 4);
  }, 0);
  return utf8Length <= 72;
}

class SetupError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// The QR every kiosk shows. The phone verifies the certificate fingerprint; a
// setup token is present only until the first administrator exists. `code` is
// what a Linux kiosk adds while a phone may choose its network.
function pairLocator(addresses, fingerprint, setupToken, code) {
  const params = addresses.slice(0, 5).map(address => `address=${encodeURIComponent(address)}`);
  params.push(`id=${encodeURIComponent(fingerprint)}`);
  if (code?.bluetooth) params.push('bluetooth=1');
  if (code) params.push(`networkToken=${encodeURIComponent(code.networkToken)}`);
  if (setupToken) params.push(`setupToken=${encodeURIComponent(setupToken)}`);
  return `servicetimer://pair?${params.join('&')}`;
}

// What a Planning Center person may do here: a role, or 'none'.
function personRole(church, id) {
  return church.people?.find(person => person.id === id)?.role ||
    (church.admins.includes(id) ? 'admin' : church.newPeople || 'operator');
}

// Everyone who signs in is remembered, so that an administrator can find them.
// Beyond the limit, whoever came first and has no role of their own goes.
function remember(church, { id, name }) {
  const known = church.people || [];
  const people = known.some(person => person.id === id)
    ? known.map(person => person.id === id ? { ...person, name } : person) : [...known, { id, name }];
  const oldest = people.findIndex(person => !person.role);
  if (people.length > PEOPLE_LIMIT) people.splice(oldest, 1);
  return { ...church, people };
}

function createSetup({ now = Date.now, randomToken, challenge, equal, storage, tokens, admin, church }) {
  let setup;
  let pending;
  let claiming;
  let oauthOperation;
  // A refresh keeps the same connection. Replacing or disconnecting it
  // invalidates service reads even if we reconnect to the same church.
  let connectionVersion = 0;
  const members = new Map(); // state -> attempt, oldest first

  function setupQr(addresses, fingerprint, code) {
    if (admin.configured()) return null;
    if (!setup || now() >= setup.expiresAt) {
      setup = { token: randomToken(), expiresAt: now() + SETUP_TTL };
    }
    if (!addresses.length && !code?.bluetooth) return null;
    return { locator: pairLocator(addresses, fingerprint, setup.token, code), expiresAt: setup.expiresAt };
  }

  async function createAdmin({ username, password, setupToken } = {}) {
    if (admin.configured() || claiming) throw new SetupError(409, 'The kiosk is already being set up.');
    if (!setup || now() >= setup.expiresAt || typeof setupToken !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(setupToken) || !equal(setup.token, setupToken)) {
      throw new SetupError(403, 'The setup code has expired or is invalid. Scan the kiosk again.');
    }
    return createLocalAdmin({ username, password });
  }

  // Without a code. Only for requests from the kiosk machine itself, or from a
  // phone beside a new kiosk that has no screen.
  async function createLocalAdmin({ username, password } = {}) {
    if (admin.configured() || claiming) throw new SetupError(409, 'The kiosk is already being set up.');
    if (typeof username !== 'string' || !username.trim() || username.trim().length > 80 ||
        !validPassword(password)) {
      throw new SetupError(400, 'Enter a username and a password of at least 8 characters and at most 72 UTF-8 bytes.');
    }
    claiming = true;
    try {
      // The adapter saves the account before issuing its authenticated session.
      const session = await admin.create(username.trim(), password);
      setup = undefined;
      return session;
    } finally {
      claiming = false;
    }
  }

  function requireAdmin(actor) {
    if (actor?.role !== 'admin' || !actor.username) throw new SetupError(403, 'Administrator access is required.');
  }

  // Display names can change or coincide, including with a kiosk username.
  function accountId(actor) {
    if (actor.local) return 'local';
    return actor.person ? `person:${actor.person}` : `kiosk:${actor.username}`;
  }

  // The account that starts a sign-in finishes it.
  async function start(actor) {
    requireAdmin(actor);
    if (oauthOperation) throw new SetupError(409, 'A Planning Center operation is already running.');
    const verifier = randomToken();
    const state = randomToken();
    const attempt = { verifier, state, account: accountId(actor), expiresAt: now() + SIGN_IN_TTL };
    pending = attempt;
    const codeChallenge = await challenge(verifier);
    if (pending !== attempt) throw new SetupError(409, 'This sign-in was replaced. Start again.');
    return { url: await authorizeUrl('openid services', state, verifier, codeChallenge), expiresAt: attempt.expiresAt };
  }

  const nonceFor = verifier => challenge(`nonce.${verifier}`);
  async function authorizeUrl(scope, state, verifier, codeChallenge) {
    const params = {
      client_id: CLIENT_ID, redirect_uri: CALLBACK, response_type: 'code', scope,
      state, nonce: await nonceFor(verifier), code_challenge: codeChallenge, code_challenge_method: 'S256',
    };
    return `${OAUTH_BASE}/authorize?` + Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  }
  async function redeem(code, verifier) {
    const result = await tokens.exchange({ client_id: CLIENT_ID, grant_type: 'authorization_code',
      redirect_uri: CALLBACK, code, code_verifier: verifier });
    const person = typeof result?.id_token === 'string' &&
      readIdentity(result.id_token, { clientId: CLIENT_ID, nonce: await nonceFor(verifier), now: now() });
    return { result, person };
  }
  // A sign-in this kiosk does not keep must not stay valid either.
  async function discard(result) {
    const token = result?.refresh_token || result?.access_token;
    if (token) try { await tokens.revoke({ client_id: CLIENT_ID, token }); } catch { /* It expires by itself. */ }
  }

  function record(result) {
    if (typeof result?.access_token !== 'string' || !result.access_token ||
        typeof result.refresh_token !== 'string' || !result.refresh_token ||
        !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
      throw new SetupError(502, 'Planning Center returned an incomplete sign-in response.');
    }
    const refreshedAt = now();
    return { accessToken: result.access_token, refreshToken: result.refresh_token,
      expiresAt: refreshedAt + result.expires_in * 1000, refreshedAt };
  }

  async function finish(actor, { code, state } = {}) {
    requireAdmin(actor);
    const attempt = pending;
    if (!attempt || now() >= attempt.expiresAt || accountId(actor) !== attempt.account ||
        typeof state !== 'string' || state.length !== attempt.state.length || !equal(attempt.state, state) ||
        typeof code !== 'string' || !code || code.length > 2048) {
      throw new SetupError(400, 'This Planning Center sign-in has expired or is invalid. Start again.');
    }
    if (oauthOperation) throw new SetupError(409, 'A Planning Center operation is already running.');
    pending = undefined;
    oauthOperation = 'exchange';
    connectionVersion++;
    try {
      const { result, person } = await redeem(code, attempt.verifier);
      const saved = record(result);
      const current = church.get();
      if (!person || (current && current.id !== person.organizationId)) {
        await discard(result);
        throw person
          ? new SetupError(409, 'This kiosk belongs to another church. Disconnect Planning Center first to change it.', 'other_church')
          : new SetupError(502, 'Planning Center did not say who signed in. Try again.');
      }
      await storage.save(saved);
      church.set({ ...current, id: person.organizationId, admins: [...new Set([...(current?.admins || []), person.id])].slice(-100) });
      return { connected: true, organization: person.organizationName };
    } finally {
      oauthOperation = undefined;
    }
  }

  // Someone signs in to the kiosk itself with their Planning Center account.
  // The state is made from `binding` and this kiosk's certificate. The app
  // checks that, so another device cannot pass off this kiosk's sign-in as its own.
  async function memberStart(peer, fingerprint) {
    if (!church.get()) {
      throw new SetupError(409, admin.configured()
        ? 'An administrator must connect this kiosk to Planning Center first. Use a kiosk account for now.'
        : 'Set up this kiosk first.', 'not_connected');
    }
    if (!fingerprint) throw new SetupError(503, 'The kiosk is starting. Try again in a moment.');
    for (const [key, attempt] of members) if (now() >= attempt.expiresAt) members.delete(key);
    const own = [...members].filter(([, attempt]) => attempt.peer === peer);
    if (own.length >= MEMBER_ATTEMPTS_PER_PEER) members.delete(own[0][0]);
    if (members.size >= MEMBER_ATTEMPTS) members.delete(members.keys().next().value);
    const verifier = randomToken(), binding = randomToken();
    const state = await challenge(`${binding}.${fingerprint}`);
    const attempt = { verifier, peer, expiresAt: now() + SIGN_IN_TTL };
    members.set(state, attempt);
    return { url: await authorizeUrl('openid', state, verifier, await challenge(verifier)), binding, expiresAt: attempt.expiresAt };
  }

  async function memberFinish({ code, state } = {}) {
    const attempt = typeof state === 'string' ? members.get(state) : undefined;
    if (!attempt || now() >= attempt.expiresAt || typeof code !== 'string' || !code || code.length > 2048) {
      throw new SetupError(400, 'This Planning Center sign-in has expired or is invalid. Start again.');
    }
    members.delete(state);
    const { result, person } = await redeem(code, attempt.verifier);
    await discard(result);
    if (!person) throw new SetupError(502, 'Planning Center did not say who signed in. Try again.');
    const current = church.get();
    if (!current || current.id !== person.organizationId) {
      throw new SetupError(403, 'This kiosk belongs to another church. Use a Planning Center account from that church, or a kiosk account.', 'other_church');
    }
    if (current.people?.find(known => known.id === person.id)?.name !== person.name) church.set(remember(current, person));
    const role = personRole(current, person.id);
    if (role === 'none') {
      throw new SetupError(403, 'Your account has no access to this kiosk. Ask an administrator of the kiosk.', 'no_access');
    }
    return { username: person.name, person: person.id, role };
  }

  let refreshPromise;
  async function credential() {
    if (refreshPromise) return refreshPromise;
    if (oauthOperation) return null;
    oauthOperation = 'refresh';
    refreshPromise = (async () => {
      const saved = await storage.load();
      if (!saved || now() - saved.refreshedAt >= MAX_REFRESH_AGE) return null;
      if (saved.expiresAt > now() + REFRESH_WINDOW) return saved.accessToken;
      let updated;
      try {
        updated = record(await tokens.refresh({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: saved.refreshToken }));
      } catch (error) {
        if (error.code !== 'invalid_grant') throw error;
        connectionVersion++;
        await storage.clear();
        return null;
      }
      // A rotating refresh token must be durable before the new access token
      // is returned to callers. Never put it in config, responses or logs.
      await storage.save(updated);
      return updated.accessToken;
    })();
    try { return await refreshPromise; }
    finally { refreshPromise = undefined; oauthOperation = undefined; }
  }

  async function disconnect(actor) {
    requireAdmin(actor);
    if (oauthOperation) throw new SetupError(409, 'A Planning Center operation is already running.');
    oauthOperation = 'disconnect';
    connectionVersion++;
    pending = undefined;
    try {
      const saved = await storage.load();
      if (saved) {
        await tokens.revoke({ client_id: CLIENT_ID, token: saved.refreshToken });
        await storage.clear();
      }
      church.set(null);
      members.clear();
      return { connected: false };
    } finally {
      oauthOperation = undefined;
    }
  }

  const isCurrent = saved => !!saved && now() - saved.refreshedAt < MAX_REFRESH_AGE;

  async function status() {
    const saved = await storage.load();
    const connected = isCurrent(saved);
    return { configured: connected, connected, oauthSupported: true, signInRequired: !connected };
  }

  return { isCurrent, setupQr, createAdmin, createLocalAdmin, start, finish, memberStart, memberFinish, credential, disconnect, status,
    connectionVersion: () => connectionVersion };
}

module.exports = { createSetup, personRole, pairLocator, SetupError, validPassword, CLIENT_ID, CALLBACK, OAUTH_BASE };
