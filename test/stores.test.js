'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { play, testflight } = require('../mobile/tool/stores');

// A store that only answers what a test expects. It records every change.
function store(t, answer) {
  const changes = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url, { method, headers, body }) => {
    const path = decodeURIComponent(url.replace(/^https:\/\/[^/]+/, ''));
    if (method !== 'GET') changes.push([method, path, typeof body === 'string' && body.startsWith('{') ? JSON.parse(body) : body]);
    const [status, data] = answer(method, path, body, headers);
    return new Response(status === 204 ? null : JSON.stringify(data), { status });
  });
  return changes;
}

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const account = { client_email: 'robot@example.test', private_key: rsa.privateKey };
const google = (over = {}) => (method, path, body) => {
  if (path === '/token') return [200, { access_token: 'synthetic' }];
  if (path.includes('/bundles')) return [200, { versionCode: String(body) === 'phone' ? 111 : 100111, sha256: over.sha256 || crypto.createHash('sha256').update(body).digest('hex') }];
  if (path.endsWith('/edits')) return [200, { id: '7' }];
  if (path.endsWith(':commit') && over.commit) return over.commit;
  return method === 'DELETE' ? [204] : [200, {}];
};
const releases = [{ track: 'internal', data: Buffer.from('phone') }, { track: 'wear:internal', data: Buffer.from('wear') }];

test('Google Play gets every bundle in one change, for internal testers only', async t => {
  const changes = store(t, google());
  await play(account, 'com.example.app', releases, '1.2.3');
  const tracks = changes.filter(([method]) => method === 'PUT').map(([, path, body]) => [path.split('/').pop(), body.releases[0].versionCodes, body.releases[0].status]);
  assert.deepEqual(tracks, [['internal', ['111'], 'completed'], ['wear:internal', ['100111'], 'completed']]);
  assert.match(changes.at(-1)[1], /edits\/7:commit$/);
  const [head, claims, signature] = new URLSearchParams(changes[0][2]).get('assertion').split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), rsa.publicKey, Buffer.from(signature, 'base64url')));
});

test('Google Play stays as it was when something is wrong', async t => {
  let changes = store(t, google({ sha256: 'other' }));
  await assert.rejects(play(account, 'com.example.app', releases, '1'), /different file/);
  assert.equal(changes.at(-1)[0], 'DELETE');
  t.mock.restoreAll();
  changes = store(t, google({ commit: [403, { error: { message: 'Not allowed.' } }] }));
  await assert.rejects(play(account, 'com.example.app', releases, '1'), /403 Not allowed/);
  assert.equal(changes.at(-1)[0], 'DELETE');
  t.mock.restoreAll();
  changes = store(t, google());
  for (const track of ['production', 'beta', 'wear:production', 'internal/../production']) {
    await assert.rejects(play(account, 'com.example.app', [{ track, data: Buffer.from('phone') }], '1'), /internal tracks/);
  }
  await assert.rejects(play(account, 'com.example.app', [], '1'), /internal tracks/);
  assert.equal(changes.length, 0);
});

const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const keys = { keyId: 'KEY', issuer: 'issuer', key: ec.privateKey };
const apple = (states, { internal = true, all = false, answered = false, review = ['READY_FOR_BETA_SUBMISSION'], notes = [] } = {}) => (method, path, body, headers) => {
  const [head, claims, signature] = headers.Authorization.slice(7).split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  if (method !== 'GET') return [204];
  if (path.includes('/apps?')) return [200, { data: [{ id: 'other', attributes: { bundleId: 'com.example.app.tv' } }, { id: 'app', attributes: { bundleId: 'com.example.app' } }] }];
  if (path.includes('/betaGroups')) return [200, { data: [{ id: 'group', attributes: { name: 'Testers', isInternalGroup: internal, hasAccessToAllBuilds: all } },
    { id: 'outside', attributes: { name: 'Church', isInternalGroup: false } }] }];
  if (path.endsWith('/betaBuildLocalizations')) return [200, { data: notes }];
  if (path.endsWith('/buildBetaDetail')) return [200, { data: { id: 'detail', attributes: { externalBuildState: review.length > 1 ? review.shift() : review[0] } } }];
  if (path.includes('filter[version]=111')) {
    const state = states.length > 1 ? states.shift() : states[0];
    return [200, { data: state ? [{ id: 'build', attributes: { processingState: state, usesNonExemptEncryption: null } }] : [] }];
  }
  return [200, { data: answered ? [{ id: 'older', attributes: { usesNonExemptEncryption: false } }] : [] }];
};
const give = external => testflight(keys, 'com.example.app', 'IOS', '111', 'Testers', external, async () => {});

test('TestFlight gives a processed build to one internal group', async t => {
  const changes = store(t, apple([undefined, 'PROCESSING', 'VALID'], { answered: true }));
  await give();
  assert.deepEqual(changes.map(([method, path]) => [method, path]), [['PATCH', '/v1/builds/build'], ['POST', '/v1/betaGroups/group/relationships/builds']]);
  assert.equal(changes[0][2].data.attributes.usesNonExemptEncryption, false, 'the same answer as for the last build');
});

test('TestFlight sends a build for outside testers to review only when their group is named', async t => {
  const outside = ['POST', '/v1/betaGroups/outside/relationships/builds'], submit = ['POST', '/v1/betaAppReviewSubmissions'];
  const run = async (options, external) => {
    const changes = store(t, apple(['VALID'], { answered: true, ...options }));
    let error;
    await give(external).catch(caught => { error = caught.message; });
    t.mock.restoreAll();
    return { error, changes: changes.map(([method, path]) => [method, path]) };
  };
  assert.deepEqual((await run({}, '')).changes.length, 2, 'only the internal group');
  const first = await run({ review: ['MISSING_EXPORT_COMPLIANCE', 'READY_FOR_BETA_SUBMISSION'] }, 'Church');
  assert.deepEqual(first.changes.slice(2), [['POST', '/v1/betaBuildLocalizations'], ['PATCH', '/v1/buildBetaDetails/detail'], outside, submit]);
  const approved = await run({ review: ['BETA_APPROVED'], notes: [{ id: 'note', attributes: { whatsNew: 'Mine' } }] }, 'Church');
  assert.deepEqual(approved.changes.slice(2), [['PATCH', '/v1/buildBetaDetails/detail'], outside], 'keeps the notes and needs no second review');
  assert.match((await run({ review: ['BETA_REJECTED'] }, 'Church')).error, /BETA_REJECTED/);
  for (const name of ['Testers', 'Nobody']) assert.deepEqual(await run({}, name), { error: `${name} is not an external group.`, changes: [] });
});

test('TestFlight changes nothing for outside testers or a refused build', async t => {
  for (const [answer, reason] of [
    [apple(['VALID'], { internal: false }), /not an internal group/], [apple(['INVALID']), /refused build 111/],
    [apple(['PROCESSING']), /still processing/], [apple(['VALID']), /encryption question/],
  ]) {
    const changes = store(t, answer);
    await assert.rejects(give(), reason);
    assert.equal(changes.length, 0);
    t.mock.restoreAll();
  }
});
