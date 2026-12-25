'use strict';

// Controller routes shared by every kiosk app. `api` needs get/post/delete(path,
// handler). Everything that differs by platform arrives through `host`:
//
//   accounts   admin(), operators(), save({ admin?, operators? }) (throws)
//   sessions   current(req), issue(req, res, account), end(req, res), revoke(name),
//              revokePeople() ends every Planning Center session, and
//              updatePeople(roleOf) gives each of them the role that applies now
//   peer(req)  address used for login throttling; trusted(req) is this machine
//   nearby(req)  may set up a new kiosk without a code; network(req) adds to the
//              sign-in status. Only Linux has these two. See NETWORK-SETUP.md
//   setup      createSetup() instance; credential() resolves an API credential
//   services   list(), save(list) (throws)
//   organization  get(), set(name)
//   church     get(), set({ id, admins, people, newPeople } or null); also given to createSetup()
//   fingerprint()  base64 SHA-256 of the kiosk certificate, or null
//   signal(req, res), newId(), onConnected()
const pco = require('./pco');
const auth = require('./auth');
const { SetupError, personRole, validPassword } = require('./kiosk-setup');

const publicAccount = ({ username, role, person }) => ({ username, role, ...(person && { planningCenter: true }) });

// Turn thrown setup and Planning Center errors into the same responses on
// every host. Credentials and upstream bodies never reach the client.
function guard(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await handler(req, res); }
    catch (error) {
      if (error instanceof SetupError) {
        return res.status(error.status).json({ error: error.message, ...(error.code && { code: error.code }) });
      }
      if (error instanceof pco.PcoError) {
        const status = error.code === 'unauthorized' ? 401 : error.code === 'rate_limited' ? 429 : 502;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      res.status(502).json({ error: 'Could not complete the kiosk request. Check the connection and try again.' });
    }
  };
}

function accountFor(accounts, username) {
  const admin = accounts.admin();
  if (admin && admin.username === username) return { ...admin, role: 'admin' };
  return accounts.operators().find(account => account.username === username);
}

// Reachable before signing in.
function mountAuth(api, host) {
  const { accounts, sessions, setup } = host;
  const codeless = req => host.trusted(req) || !!host.nearby?.(req);
  const throttled = (req, res) => {
    const peer = host.peer(req);
    if (host.trusted(req) || !auth.loginLockedOut(peer)) return false;
    res.status(429).set('Retry-After', String(auth.loginRetryAfter(peer)))
      .json({ error: 'Too many sign-in attempts. Try again shortly.' });
    return true;
  };

  api.get('/api/auth/status', guard((req, res) => {
    const session = sessions.current(req);
    const setupRequired = !accounts.admin();
    res.json({ authenticated: !!session, setupRequired,
      ...(setupRequired && !codeless(req) && { setupTokenRequired: true }),
      planningCenter: !setupRequired && !!host.church.get(), ...host.network?.(req),
      ...(session && { account: publicAccount(session) }) });
  }));

  api.post('/api/auth/setup', guard(async (req, res) => {
    if (throttled(req, res)) return;
    const body = req.body || {};
    const account = codeless(req)
      ? await setup.createLocalAdmin(body)
      : await setup.createAdmin(body);
    auth.clearLoginFailures(host.peer(req));
    sessions.issue(req, res, account);
    res.json({ ok: true, authenticated: true, setupRequired: false, account: publicAccount(account) });
  }));

  api.post('/api/auth/login', guard(async (req, res) => {
    if (throttled(req, res)) return;
    if (!accounts.admin()) return res.status(400).json({ error: 'Set up this kiosk first.' });
    const { username, password } = req.body || {};
    const account = accountFor(accounts, username);
    // Counted before the check, which takes a moment: guesses sent at the same
    // time must not get past the limit. A correct password clears the count.
    if (!host.trusted(req)) auth.recordLoginFailure(host.peer(req));
    const valid = typeof password === 'string' && account && await auth.verifyPassword(password, account.passwordHash);
    const current = accountFor(accounts, username);
    if (!valid || current?.passwordHash !== account.passwordHash || current?.role !== account.role) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    auth.clearLoginFailures(host.peer(req));
    sessions.issue(req, res, account);
    res.json({ ok: true, authenticated: true, account: publicAccount(account) });
  }));

  api.post('/api/auth/planning-center/start', guard(async (req, res) => {
    if (throttled(req, res)) return;
    res.json(await setup.memberStart(host.peer(req), host.fingerprint()));
  }));
  api.post('/api/auth/planning-center/finish', guard(async (req, res) => {
    if (throttled(req, res)) return;
    let account;
    try { account = await setup.memberFinish(req.body); }
    catch (error) {
      if (!host.trusted(req) && [400, 403].includes(error.status)) auth.recordLoginFailure(host.peer(req));
      throw error;
    }
    auth.clearLoginFailures(host.peer(req));
    sessions.issue(req, res, account);
    res.json({ ok: true, authenticated: true, account: publicAccount(account) });
  }));

  api.post('/api/auth/logout', guard((req, res) => {
    sessions.end(req, res);
    res.json({ ok: true });
  }));
}

function mountOperators(api, host) {
  const { accounts, sessions, church } = host;
  api.get('/api/operators', guard((req, res) => {
    const admin = accounts.admin();
    res.json({ accounts: [
      ...(admin ? [{ username: admin.username, role: 'admin', primary: true }] : []),
      ...accounts.operators().map(publicAccount),
    ], ...people(req) });
  }));

  // People of the kiosk's church who signed in with Planning Center, and what
  // somebody new may do. Absent while the kiosk belongs to no church.
  function people(req) {
    const current = church.get();
    return current && { newPeople: current.newPeople || 'operator', people: (current.people || [])
      .map(({ id, name }) => ({ id, name, role: personRole(current, id), ...(id === req.actor?.person && { self: true }) }))
      .sort((a, b) => a.name.localeCompare(b.name)) };
  }
  function changePeople(req, res, next) {
    church.set(next);
    sessions.updatePeople(id => personRole(next, id));
    res.json(people(req));
  }
  api.post('/api/operators/people', guard((req, res) => {
    const { id, role } = req.body || {};
    const current = church.get();
    if (!current?.people?.some(person => person.id === id)) return res.status(404).json({ error: 'Person not found.' });
    if (![...auth.ROLES, 'none'].includes(role)) return res.status(400).json({ error: 'Choose what this person can do.' });
    if (id === req.actor?.person) return res.status(400).json({ error: 'You cannot change your own access. Ask another administrator.' });
    changePeople(req, res, { ...current, people: current.people.map(person => person.id === id ? { ...person, role } : person) });
  }));
  api.post('/api/operators/new-people', guard((req, res) => {
    const role = req.body?.role;
    const current = church.get();
    if (!current) return res.status(409).json({ error: 'Connect this kiosk to Planning Center first.' });
    // Nobody becomes an administrator without being chosen.
    if (!['operator', 'viewer', 'none'].includes(role)) return res.status(400).json({ error: 'Choose what new people can do.' });
    changePeople(req, res, { ...current, newPeople: role });
  }));

  api.post('/api/operators', guard(async (req, res) => {
    const { username: raw, role, password } = req.body || {};
    const username = typeof raw === 'string' ? raw.trim() : '';
    const find = () => accounts.operators().find(account => account.username === username);
    if (!username || username.length > 80 || !auth.ROLES.includes(role) || username === accounts.admin()?.username) {
      return res.status(400).json({ error: 'Enter a unique username and an account role.' });
    }
    const existing = find();
    if (!existing && accounts.operators().length >= 100) return res.status(400).json({ error: 'Account limit reached.' });
    if ((!existing || password !== undefined) && !validPassword(password)) {
      return res.status(400).json({ error: 'Password must be at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    const passwordHash = password === undefined ? existing.passwordHash : await auth.hashPassword(password);
    // Hashing yields, so another request may have changed the list.
    if (find() !== existing || username === accounts.admin()?.username ||
        (!existing && accounts.operators().length >= 100)) {
      return res.status(409).json({ error: 'Accounts changed. Refresh and try again.' });
    }
    const account = { username, role, passwordHash };
    const operators = accounts.operators();
    accounts.save({ operators: existing ? operators.map(item => item === existing ? account : item) : [...operators, account] });
    sessions.revoke(username);
    res.json({ account: publicAccount(account) });
  }));

  // The administrator's own password. It needs the current one, even in the
  // settings window, and signs out every other session of that account.
  api.post('/api/operators/password', guard(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    const admin = accounts.admin();
    if (!admin) return res.status(409).json({ error: 'Set up this kiosk first.' });
    if (typeof currentPassword !== 'string' || !await auth.verifyPassword(currentPassword, admin.passwordHash)) {
      return res.status(403).json({ error: 'The current password is incorrect.' });
    }
    if (!validPassword(newPassword)) {
      return res.status(400).json({ error: 'Password must be at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    const passwordHash = await auth.hashPassword(newPassword);
    if (accounts.admin()?.passwordHash !== admin.passwordHash) return res.status(409).json({ error: 'Accounts changed. Refresh and try again.' });
    const account = { ...admin, role: 'admin', passwordHash };
    accounts.save({ admin: account });
    sessions.revoke(admin.username);
    if (!host.trusted(req) && req.actor?.username === admin.username) sessions.issue(req, res, account);
    res.json({ ok: true });
  }));

  api.post('/api/operators/remove', guard((req, res) => {
    const username = req.body?.username;
    const operators = accounts.operators();
    if (!operators.some(account => account.username === username)) return res.status(404).json({ error: 'Account not found.' });
    accounts.save({ operators: operators.filter(account => account.username !== username) });
    sessions.revoke(username);
    res.json({ ok: true });
  }));
}

function mountPlanningCenter(api, host) {
  const { setup, services, organization } = host;

  async function status() {
    const current = await setup.status();
    return { ...current, organization: current.connected ? organization.get() || null : null,
      ...(host.legacyKey?.() && !current.connected && { configured: true, legacyKey: true }) };
  }
  async function connected(name) {
    organization.set(name);
    host.onConnected?.();
    return status();
  }
  async function plans(req, res) {
    const apiKey = await host.credential();
    if (!apiKey) throw new SetupError(400, 'Sign in to Planning Center first.', 'unauthorized');
    return pco.listPlanGroups({ apiKey, signal: host.signal(req, res) });
  }
  const flatten = groups => groups.flatMap(group => group.serviceTypes.flatMap(type => type.plans));

  api.get('/api/pco/status', guard(async (req, res) => res.json(await status())));
  api.post('/api/pco/oauth/start', guard(async (req, res) => res.json(await setup.start(req.actor))));
  api.post('/api/pco/oauth/finish', guard(async (req, res) => {
    const { organization: name } = await setup.finish(req.actor, req.body);
    res.json(await connected(name));
  }));
  const disconnect = guard(async (req, res) => {
    await setup.disconnect(req.actor);
    organization.set(null);
    host.sessions.revokePeople();
    res.json(await status());
  });
  api.delete('/api/pco/oauth', disconnect);
  api.post('/api/pco/oauth/disconnect', disconnect);

  api.get('/api/pco/plans', guard(async (req, res) => {
    const groups = await plans(req, res);
    const existing = new Set(services.list().map(service => service.serviceId));
    for (const plan of flatten(groups)) plan.existing = existing.has(plan.id);
    res.json({ groups });
  }));

  api.post('/api/pco/import', guard(async (req, res) => {
    const ids = Array.isArray(req.body?.planIds) ? [...new Set(req.body.planIds.map(String))] : [];
    if (!ids.length || ids.length > 100 || ids.some(id => !/^\d+$/.test(id))) {
      return res.status(400).json({ error: 'Choose a service plan.' });
    }
    const available = flatten(await plans(req, res));
    const saved = [...services.list()];
    const created = [];
    const skipped = [];
    for (const id of ids) {
      const plan = available.find(item => item.id === id);
      if (saved.some(service => service.serviceId === id)) { skipped.push({ id, reason: 'already exists' }); continue; }
      if (!plan) { skipped.push({ id, reason: 'not found' }); continue; }
      const service = { id: host.newId(), serviceId: id, serviceTypeId: plan.serviceTypeId || null,
        name: `${plan.serviceTypeName} · ${plan.shortDates || plan.sortDate || id}` };
      created.push(service);
      saved.push(service);
    }
    services.save(saved);
    res.json({ ok: true, created, skipped });
  }));

  return { status };
}

// unload(service, actor) takes the service off the screens first. It returns
// false while an emergency hold protects the running timer.
function mountServices(api, { services, unload }) {
  api.post('/api/services/remove', guard((req, res) => {
    const service = services.list().find(item => item.id === req.body?.id);
    if (!service) return res.status(404).json({ error: 'Service not found.' });
    if (!unload(service, req.actor)) return res.status(409).json({ error: 'Release the emergency hold first.', code: 'held' });
    services.save(services.list().filter(item => item !== service));
    res.json({ ok: true });
  }));
}

module.exports = { guard, mountAuth, mountOperators, mountPlanningCenter, mountServices };
