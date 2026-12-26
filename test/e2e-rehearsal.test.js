'use strict';

// A phone, a second operator and a following TV talk to the real host bundle
// through the fixture's loopback HTTPS listener. Only the kiosk sees /display.
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { once } = require('node:events');
const { certificate, createKiosk, listen } = require('./helpers/kiosk');
const { startMockPco } = require('./helpers/mock-pco');

function remote(address) {
  const cert = new X509Certificate(certificate());
  const agent = new https.Agent({ ca: cert.toString(), servername: 'synthetic-kiosk-one', keepAlive: true });
  let cookie;
  return async (route, body, { token, status = 200 } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = 'Bearer ' + token;
    const request = https.request(address + '/api/' + route, {
      agent, headers, method: body === undefined ? 'GET' : 'POST',
    });
    const response = once(request, 'response');
    request.end(JSON.stringify(body));
    const [res] = await response;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks));
    assert.equal(res.statusCode, status, route + ' ' + (data.error || ''));
    const session = res.headers['set-cookie']?.[0];
    if (session) cookie = session.split(';')[0];
    return data;
  };
}

test('two operators rehearse over HTTPS, lose Planning Center, restart on hold and finish offline', async t => {
  const pco = await startMockPco({ requiredAuth: 'synthetic-access', items: [
    { title: 'Welcome', length: 60 }, { title: 'Closing', length: 30 },
  ] });
  t.after(() => { if (pco.server.listening) return pco.close(); });
  let now = Date.now();
  const fixture = createKiosk({ now: () => now, pcoBase: 'http://127.0.0.1:' + pco.port + '/services/v2' });
  let host = fixture.boot();
  // Retain the clients and port while restarting the embedded runtime and storage.
  const listener = await listen({
    dispatch: message => host.dispatch(message),
    display: addresses => host.display(addresses),
    local: (...args) => host.local(...args),
  });
  t.after(() => listener.close());
  const screen = async () => (await fetch('http://127.0.0.1:' + listener.port + '/api/display')).json();
  const scan = new URL((await screen()).locator).searchParams;
  const address = scan.get('address');
  assert.equal(address, 'https://127.0.0.1:' + listener.httpsPort);
  assert.equal(scan.get('id'), fixture.fingerprint);
  const owner = remote(address), desk = remote(address), tv = remote(address);
  const account = { username: 'Desk', password: 'synthetic-desk' };
  await owner('auth/setup', { username: 'Director', password: 'synthetic-director', setupToken: scan.get('setupToken') });
  const { url } = await owner('pco/oauth/start', {});
  await owner('pco/oauth/finish', { state: new URL(url).searchParams.get('state'), code: 'fixture-code' });
  assert.equal((await screen()).view.screen, 'ready');
  await owner('operators', { ...account, role: 'operator' });
  await desk('auth/login', account);
  const { code } = await owner('displays/enroll', { name: 'Stage' });
  const { token } = await tv('tv-display/enroll', { code });
  const stage = () => tv('tv-display/snapshot', undefined, { token });

  const { groups } = await desk('pco/plans');
  const plan = groups.find(group => group.name === 'Weekend').serviceTypes[0].plans[0];
  const { created: [{ id }] } = await desk('pco/import', { planIds: [plan.id] });
  const { planHash } = await desk('timer/plan?id=' + id);
  let timer = await desk('timer');
  async function command(client, action, args = {}) {
    timer = await client('timer', { action, revision: timer.revision, indexAtClick: timer.index, ...args });
  }
  await command(desk, 'load', { id, planHash });
  assert.equal((await stage()).view.message, 'Paused');
  await pco.close();
  await desk('timer/plan/check', { id }, { status: 502 });
  await command(desk, 'settings', { seconds: 10, showNext: false });
  await command(desk, 'start');
  now += 12500;
  await command(owner, 'adjust', { seconds: -45 });
  assert.equal(timer.deadline, now + 2500);
  assert.equal(timer.remaining, 2500);
  now += 3750;
  for (const snapshot of [await desk('timer'), await screen(), await stage()]) {
    assert.equal(snapshot.now, now);
    assert.equal(snapshot.remaining, -1250);
    assert.equal(snapshot.deadline, now - 1250);
    assert.equal(snapshot.warning, 10);
  }
  assert.equal((await stage()).view.next, '');
  await command(owner, 'hold');
  await command(desk, 'cue', { text: '  Wait for 🎤  ' });
  const held = await stage();
  assert.equal(held.view.message, 'Emergency hold · Stand by');
  assert.equal(held.view.cue, 'Wait for 🎤');
  assert.equal(held.remaining, -1250);
  assert.equal(held.deadline, null);

  now += 90000;
  host = fixture.boot();
  await desk('timer', undefined, { status: 401 });
  await desk('auth/login', account);
  timer = await desk('timer');
  assert.equal(timer.hold.by, 'Director');
  assert.equal(timer.cue.by, 'Desk');
  assert.equal(timer.remaining, -1250);
  assert.deepEqual((await stage()).view, held.view);
  await command(desk, 'releaseHold');
  assert.equal(timer.deadline, null);
  await command(desk, 'clearCue');
  await command(desk, 'jump', { index: 1 });
  await command(desk, 'duration', { seconds: 20 });
  await command(desk, 'start');
  now += 20000;
  const end = await stage();
  assert.equal(end.title, 'Closing');
  assert.equal(end.remaining, 0);
  assert.equal(end.cue, null);
  await desk('deselect', { revision: timer.revision });
  assert.equal((await screen()).view.screen, 'ready');
  assert.equal((await stage()).active, false);
  const { active, runs } = await desk('timer/history');
  assert.equal(active, null);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].items.map(item => item.actualMs), [16250, 20000]);
  assert.deepEqual(await desk('timer/history/summary'), {
    count: 1, plannedSeconds: 90, actualMs: 36250, varianceMs: -53750,
  });
  const { events } = await desk('timer/events');
  assert.ok(events.every(event => event.runId === runs[0].id));
  assert.deepEqual(events.filter(event => event.actor.username === 'Director').map(event => event.action), ['hold', 'adjust']);
});
