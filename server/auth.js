'use strict';

// Kiosk accounts and their sessions. A session is an HttpOnly cookie that holds
// a random token. The kiosk's own settings window needs no session, because its
// requests never cross the network.

const crypto = require('crypto');

const SESSION_COOKIE = 'kiosk_session';
const sessions = new Map(); // token -> { username, role, scope, person, createdAt }. A scope may bring its own clock.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
// Sign-ins count elapsed time, so correcting a slow clock ends none of them.
const clock = scope => (scope?.elapsedMs || Date.now)();
const ROLES = Object.freeze(['admin', 'operator', 'viewer']);

// Login-attempt limiting. Failures are tracked per client IP so a brute-force
// attempt from the network can't hammer the login endpoints. A restart resets
// the counters.
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 60 * 1000;
const loginFailures = new Map(); // clientIp -> { count, resetAt }

// Track a failed login attempt; returns true when the client has reached the
// failure limit and the next attempt will be locked out.
function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count >= LOGIN_MAX_FAILURES;
}

function loginLockedOut(ip) {
  const entry = loginFailures.get(ip);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    loginFailures.delete(ip);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

function loginRetryAfter(ip) {
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= Date.now()) return 0;
  return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
}

function clearLoginFailures(ip) {
  loginFailures.delete(ip);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const name = part.slice(0, eq).trim();
      try { out[name] = decodeURIComponent(part.slice(eq + 1).trim()); } catch { /* malformed cookie */ }
    }
  }
  return out;
}

function sessionToken(req) {
  return parseCookies(req)[SESSION_COOKIE];
}

function createSession(username, { role = 'admin', scope = null, person = null } = {}) {
  if (!ROLES.includes(role)) throw new TypeError('Unknown account role');
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username, role, scope, person, createdAt: clock(scope) });
  return token;
}

function getSession(token, scope) {
  const session = token ? sessions.get(token) : null;
  if (!session) return null;
  if (clock(session.scope) - session.createdAt >= SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  return scope !== undefined && session.scope !== scope ? null : session;
}

function revokeSessions(username, scope) {
  for (const [token, session] of sessions) {
    if (session.username === username && session.scope === scope && !session.person) sessions.delete(token);
  }
}
// Gives everyone who signed in with Planning Center the role that applies now.
// Without one, the session ends.
function updatePeople(scope, roleOf) {
  for (const [token, session] of sessions) {
    if (!session.person || session.scope !== scope) continue;
    const role = roleOf(session.person);
    if (ROLES.includes(role)) session.role = role; else sessions.delete(token);
  }
}
// `person` is the Planning Center user id of someone who signed in with it.
function revokePeople(scope) {
  for (const [token, session] of sessions) if (session.person && session.scope === scope) sessions.delete(token);
}


function destroySession(token) {
  if (token) sessions.delete(token);
}

function setSessionCookie(res, token, secure) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`);
}

// The default for new routes is administrator-only. Each lower role receives
// only the existing and explicitly supported live-operation endpoints.
// The loaded plan is in /timer. Both preview routes fetch fresh data from Planning Center.
const viewerReads = new Set(['/cues', '/state', '/health', '/timer', '/timer/events', '/timer/history', '/timer/history/summary']);
const operatorReads = new Set([...viewerReads, '/timer/plan', '/timer/plan/check', '/pco/status', '/pco/plans', '/tv/status']);
const operatorWrites = new Set(['/timer/control', '/cues/enabled', '/timer', '/deselect', '/pco/import', '/timer/plan', '/timer/plan/check', '/pairing/showqr']);
function requireRole(req, res, next) {
  const role = req.actor?.role;
  if (role === 'admin') return next();
  const method = req.method;
  const route = req.path;
  if (role === 'viewer' && method === 'GET' && viewerReads.has(route)) return next();
  if (role === 'operator' && ((method === 'GET' && operatorReads.has(route)) ||
      (method === 'POST' && operatorWrites.has(route)))) return next();
  res.status(403).json({ error: 'This account does not have permission for this action.', code: 'forbidden' });
}


// Restoring a timer or signing in with Planning Center needs no password
// tables. The bundled CommonJS loader initializes them once on first use.
function hashPassword(plain) {
  return require('bcryptjs').hash(plain, 10);
}

function verifyPassword(plain, hash) {
  return require('bcryptjs').compare(plain, hash);
}

module.exports = {
  SESSION_COOKIE,
  ROLES,
  SESSION_TTL_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  clearLoginFailures,
  createSession,
  destroySession,
  getSession,
  hashPassword,
  loginLockedOut,
  loginRetryAfter,
  parseCookies,
  recordLoginFailure,
  requireRole,
  revokePeople,
  revokeSessions,
  sessionToken,
  setSessionCookie,
  updatePeople,
  clearSessionCookie,
  verifyPassword,
};
