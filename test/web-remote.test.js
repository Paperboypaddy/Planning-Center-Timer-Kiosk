'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createKiosk, listen } = require('./helpers/kiosk');
const { startRemote } = require('../web/remote');
const { demoKiosk } = require('../web/demo');
const { pinnedKiosk } = require('../web/kiosk');

function tab(base) {
  let session;
  return async (path, body, extra) => {
    const response = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin: base, 'content-type': 'application/json', 'x-service-timer': 'web',
        ...(session && { 'x-panel-session': session }), ...extra },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (response.ok && path === 'auth/login') session = response.headers.get('x-panel-session');
    return { status: response.status, data: await response.json() };
  };
}

test('the local remote signs tabs in separately on the native HTTPS listener', async t => {
  const host = createKiosk();
  const kiosk = host.boot();
  const credentials = { username: 'Example', password: randomUUID() };
  await kiosk.local('auth/setup', credentials);
  const server = await listen(kiosk);
  t.after(() => server.close());
  const address = 'https://127.0.0.1:' + server.httpsPort;
  const remote = await startRemote(pinnedKiosk(address, host.fingerprint));
  t.after(() => remote.close());
  const one = tab(remote.base), two = tab(remote.base);
  assert.equal((await one('timer')).status, 401);
  assert.equal((await one('auth/login', { ...credentials, password: 'wrong' })).status, 401);
  assert.equal((await one('auth/login', credentials)).status, 200);
  assert.equal((await two('timer')).status, 401);
  assert.equal((await two('auth/login', credentials)).status, 200);
  assert.deepEqual((await one('state')).data, { services: [] });
  assert.equal((await one('auth/logout', {})).status, 200);
  assert.equal((await one('timer')).status, 401);
  assert.equal((await two('timer')).data.account.username, 'Example');
});

test('the remote only forwards panel requests to the fixed set of kiosk routes', async t => {
  let count = 0;
  const remote = await startRemote({ dispatch() { count++; } });
  t.after(() => remote.close());
  const call = tab(remote.base);
  for (const path of ['display', 'operators', 'auth/setup', 'timer?x=1', 'update', 'settings']) {
    assert.equal((await call(path, {})).status, 404);
  }
  assert.equal((await call('auth/login', {}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await call('auth/login', {}, { 'x-service-timer': '' })).status, 403);
  assert.equal((await call('auth/login', {}, { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await call('auth/login', { text: 'a'.repeat(17000) })).status, 400);
  assert.equal(count, 0);
});

test('two web tabs can hand off an idle timer without changing kiosk policy', async t => {
  const kiosk = createKiosk({ config: { singleController: true } }).boot();
  const credentials = { username: 'Example', password: randomUUID() };
  await kiosk.local('auth/setup', credentials);
  const remote = await startRemote({ dispatch: message => kiosk.dispatch({ ...message, peer: '192.0.2.33' }) });
  t.after(() => remote.close());
  const one = tab(remote.base), two = tab(remote.base);
  for (const client of [one, two]) assert.equal((await client('auth/login', credentials)).status, 200);
  const { control } = (await one('timer')).data;
  assert.equal(control.enabled, true);
  const change = (client, action, revision) => client('timer/control', { action, revision });
  assert.equal((await change(one, 'disable', control.revision)).status, 400);
  const first = await change(one, 'take', control.revision);
  assert.equal(first.data.mine, true);
  assert.equal((await two('timer')).data.control.mine, false);
  assert.equal((await change(two, 'take', control.revision)).status, 409);
  const free = await change(one, 'release', first.data.revision);
  assert.equal(free.data.holder, null);
  assert.equal((await change(two, 'take', free.data.revision)).data.mine, true);
});

test('sample kiosk supports viewer, operator, review, loading and running without a real account', async t => {
  const remote = await startRemote(await demoKiosk());
  t.after(() => remote.close());
  const operator = tab(remote.base), viewer = tab(remote.base);
  assert.equal((await operator('auth/login', {})).data.account.role, 'operator');
  assert.equal((await viewer('auth/login', { role: 'viewer' })).data.account.role, 'viewer');
  const initial = (await viewer('timer')).data;
  const start = { action: 'start', revision: initial.revision, indexAtClick: 0 };
  assert.equal((await viewer('timer', start)).status, 403);
  assert.equal((await operator('timer', start)).status, 200);
  assert.equal((await operator('timer', start)).status, 409);
  const running = (await viewer('timer')).data;
  assert.ok(running.deadline);
  assert.equal((await operator('deselect', { revision: running.revision })).status, 200);
  assert.equal((await viewer('timer/history')).data.runs.length, 1);
  const idle = (await operator('timer')).data;
  assert.equal(idle.items, undefined);
  const { groups } = (await operator('pco/plans')).data;
  const planIds = groups.flatMap(g => g.serviceTypes.flatMap(type => type.plans.map(plan => plan.id)));
  const imported = (await operator('pco/import', { planIds })).data;
  assert.equal(imported.created.length, 2);
  const orders = [];
  let { revision } = idle;
  for (const { id } of imported.created) {
    const plan = (await operator('timer/plan', { id })).data;
    assert.ok(plan.planHash);
    orders.push(plan.items);
    const loaded = await operator('timer', { action: 'load', revision, id, planHash: plan.planHash });
    assert.equal(loaded.data.id, id);
    assert.equal(loaded.data.deadline, null);
    assert.deepEqual(loaded.data.times, plan.times);
    assert.ok(Date.parse(plan.times[0].startsAt) > Date.parse(initial.times[0].startsAt));
    revision = loaded.data.revision;
  }
  assert.notDeepEqual(orders[0], orders[1]);
  assert.ok(orders.flat().some(item => item.pre));
  assert.ok(orders.flat().some(item => !item.seconds));
});

test('demo schedule starts shortly after launch and stays fixed through preview and automatic follow', async t => {
  const before = Date.now();
  const remote = await startRemote(await demoKiosk());
  t.after(() => remote.close());
  const operator = tab(remote.base);
  await operator('auth/login', {});
  const initial = (await operator('timer')).data;
  assert.deepEqual(initial.items.slice(0, 2), [
    { id: '1', title: 'Welcome and announcements', seconds: 180 },
    { id: '2', title: 'Opening song', seconds: 240 },
  ]);
  const time = initial.times.find(entry => entry.id === initial.planTimeId);
  const startsAt = Date.parse(time.startsAt);
  assert.ok(startsAt >= before + 120000 && startsAt <= initial.now + 180000);
  const review = (await operator('timer/plan', { id: initial.id })).data;
  assert.equal(review.changed, false);
  assert.deepEqual(review.times, initial.times);
  assert.deepEqual(review.items, initial.items);
  const following = await operator('timer', { action: 'schedule', timeId: time.id, revision: initial.revision });
  assert.equal(following.status, 200);
  assert.equal(following.data.index, -1);
  assert.equal(following.data.deadline, startsAt);
  assert.ok(following.data.remaining > 0);
});

test('remote checks the configured certificate and setup state before sign-in', async t => {
  const host = createKiosk();
  const kiosk = host.boot();
  const server = await listen(kiosk);
  t.after(() => server.close());
  const address = 'https://127.0.0.1:' + server.httpsPort;
  const remote = await startRemote(pinnedKiosk(address, host.fingerprint));
  t.after(() => remote.close());
  const info = async base => (await fetch(base + '/remote.json', { headers: { 'X-Service-Timer': 'web' } })).json();
  assert.deepEqual(await info(remote.base), { address, demo: false, setupRequired: true });
  await kiosk.local('auth/setup', { username: 'Test', password: randomUUID() });
  assert.deepEqual(await info(remote.base), { address, demo: false, setupRequired: false });
  const mismatch = await startRemote(pinnedKiosk(address, '00'.repeat(32)));
  t.after(() => mismatch.close());
  assert.equal((await info(mismatch.base)).code, 'certificate_changed');
});

test('the remote preserves a sign-in wait without retrying the request', async t => {
  let count = 0;
  const remote = await startRemote({ dispatch() {
    count++;
    return { status: 429, headers: { 'Retry-After': '18' }, body: { error: 'Wait for sign-in.' } };
  } });
  t.after(() => remote.close());
  const response = await fetch(remote.base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: remote.base, 'x-service-timer': 'web' }, body: '{}',
  });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '18');
  assert.equal(response.headers.get('x-panel-session'), null);
  assert.equal(count, 1);
});

test('the remote serves the page, shared palette and every imported module without a build', async t => {
  const remote = await startRemote({});
  t.after(() => remote.close());
  const source = async (path, type) => {
    const response = await fetch(new URL(path, remote.base));
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').startsWith(type), path);
    return response.text();
  };
  const html = await source('/', 'text/html');
  const css = await source(html.match(/rel="stylesheet" href="([^"]+)"/)[1], 'text/css');
  const { color } = require('../design/tokens.json');
  for (const [name, value] of Object.entries(color)) assert.ok(css.includes('--' + name + ':' + value));
  const modules = new Set([html.match(/type="module" src="([^"]+)"/)[1]]);
  for (const path of modules) {
    const code = await source(path, 'text/javascript');
    // Match imports, not prose like "Release control from" in a confirmation.
    for (const match of code.matchAll(/^\s*import\s+(?:[^'";]+?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      const url = new URL(match[1], remote.base + path);
      assert.equal(url.origin, remote.base);
      modules.add(url.pathname);
    }
  }
});
