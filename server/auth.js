'use strict';

// Session-based authentication for the control panel.
//
// The panel is a cookie-authenticated login page (not HTTP Basic Auth):
//   - first run on a fresh machine shows a "create admin account" screen
//   - afterwards the panel is a normal username/password login
//   - sessions are HttpOnly cookies holding a server-side random token
//
// Loopback clients (the kiosk's own window and the local control server) skip
// auth entirely, so the TV display and local calls work without a login. LAN
// clients must present a valid session cookie to use the API.
//
// Auth lives in the app itself on every platform; Caddy (Linux/macOS) is just
// a TLS reverse proxy now.

const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const SESSION_COOKIE = 'kiosk_session';
const sessions = new Map(); // token -> { username, role, scope, person, createdAt }
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ROLES = Object.freeze(['admin', 'operator', 'viewer']);

// Login-attempt limiting. Failures are tracked per client IP so a brute-force
// attempt on the LAN panel can't hammer the login/setup endpoints. In-memory
// is fine here: the process is the only thing enforcing it, and a restart
// simply resets the counters.
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 60 * 1000;
const loginFailures = new Map(); // clientIp -> { count, resetAt }

function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

// The client's effective address.
//
// The control server binds to loopback only (Linux/macOS), so every request
// arrives with req.socket.remoteAddress === 127.0.0.1 — including LAN clients
// that came through the Caddy TLS reverse proxy. We must NOT treat those as
// loopback or the login page is bypassed for anyone on the network.
//
// Rule: consult X-Forwarded-For only when the direct peer is loopback (i.e.
// the request went through a trusted local proxy such as Caddy), and take the
// RIGHTMOST entry — the address the proxy actually saw, which it appends to
// any client-supplied value. A LAN attacker cannot forge a loopback address
// because Caddy appends their real IP after whatever they send, and the
// Windows HTTPS listener is reached directly (non-loopback peer), so its XFF
// header is never trusted here.
function clientAddress(req) {
  const peer = req.socket.remoteAddress;
  if (isLoopback(peer)) {
    const xff = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return peer;
}

// The address bar names this computer itself. A web page that points its own
// domain at 127.0.0.1 is refused.
function hasLocalHost(req) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}

// A request from the kiosk's own screen. It needs no login, so requests that
// another website starts in a browser on this computer must not count.
function isLocalRequest(req) {
  if (!isLoopback(clientAddress(req)) || !hasLocalHost(req)) return false;
  const { origin } = req.headers;
  if (origin && !['http://', 'https://'].some(scheme => origin.toLowerCase() === scheme + req.headers.host.toLowerCase())) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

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
  sessions.set(token, { username, role, scope, person, createdAt: Date.now() });
  return token;
}

function getSession(token, scope) {
  const session = token ? sessions.get(token) : null;
  if (!session) return null;
  if (Date.now() - session.createdAt >= SESSION_TTL_MS) {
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
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// Protect every non-auth /api route: allow the kiosk's own screen, otherwise require a valid
// session cookie. Uses clientAddress() so LAN clients that arrive via the Caddy
// reverse proxy (direct peer is loopback) are not mistaken for local traffic.
function requireAuth(req, res, next) {
  const session = getSession(sessionToken(req), req.authScope);
  if (session) {
    req.actor = { username: session.username, role: session.role };
    return next();
  }
  if (isLocalRequest(req)) {
    req.actor = { username: 'Local kiosk', role: 'admin', local: true };
    return next();
  }
  res.status(401).json({ error: 'authentication required' });
}

// The default for new routes is administrator-only. Each lower role receives
// only the existing and explicitly supported live-operation endpoints.
const viewerReads = new Set(['/state', '/health', '/display', '/timer', '/timer/events', '/timer/history', '/timer/history/summary', '/timer/plan', '/timer/plan/check']);
const operatorReads = new Set([...viewerReads, '/pco/status', '/pco/plans', '/tv/status']);
const operatorWrites = new Set(['/timer', '/deselect', '/pco/import', '/timer/plan', '/timer/plan/check', '/pairing/showqr']);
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


function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// True when the panel is served over TLS (in-server HTTPS, or behind a proxy
// that forwarded https). Cookies get the Secure flag only then, so the panel
// also works over plain HTTP in development.
function requestIsSecure(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

module.exports = {
  SESSION_COOKIE,
  ROLES,
  SESSION_TTL_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  clearLoginFailures,
  clientAddress,
  createSession,
  destroySession,
  getSession,
  hasLocalHost,
  hashPassword,
  isLocalRequest,
  isLoopback,
  loginLockedOut,
  loginRetryAfter,
  parseCookies,
  recordLoginFailure,
  requestIsSecure,
  requireAuth,
  requireRole,
  revokePeople,
  revokeSessions,
  sessionToken,
  setSessionCookie,
  clearSessionCookie,
  verifyPassword,
};
