'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

const release = (tag_name, extra) => ({ tag_name, ...extra });

test('a moving release feed cannot substitute a different version after the operator confirms', async () => {
  let latest = release('v2026.8.600');
  const fixture = createKiosk({ device: { canUpdate: true }, releases: () => [200, latest] });
  const kiosk = fixture.boot();
  const confirmed = (await kiosk.local('update/status')).data.latestVersion;
  latest = release('2026.8.601');
  const stale = await kiosk.local('update', { expectedVersion: confirmed });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /check for updates/i);
  assert.deepEqual(fixture.ran, []);
  const current = (await kiosk.local('update/status')).data.latestVersion;
  const result = await kiosk.local('update', { expectedVersion: current });
  assert.equal(result.status, 200);
  assert.deepEqual(fixture.ran, [{ name: 'update', version: '2026.8.601' }]);
});

test('turning off beta offers invalidates a confirmation while leaving the newer stable version available', async () => {
  const fixture = createKiosk({ device: { canUpdate: true }, releases: url => [200,
    url.endsWith('/latest') ? release('2026.9.100') : [release('2026.9.200-beta', { prerelease: true })]] });
  const kiosk = fixture.boot();
  await kiosk.local('settings', { updatePrereleases: true });
  const { latestVersion } = (await kiosk.local('update/status')).data;
  await kiosk.local('settings', { updatePrereleases: false });
  assert.equal((await kiosk.local('update', { expectedVersion: latestVersion })).status, 409);
  assert.deepEqual(fixture.ran, []);
  assert.equal((await kiosk.local('update/status')).data.latestVersion, '2026.9.100');
});

test('the beta feed chooses the highest usable release, including stable updates', async () => {
  const feed = [
    release('mobile-4.1'), release('2026.9.500-beta-1'), release('2026.9.600', { draft: true }),
    release('2026.9.100-beta.9', { prerelease: true }), release('v2026.9.100-beta.10', { prerelease: true }),
    release('2026.8.3100'),
  ];
  const fixture = createKiosk({ releases: () => [200, feed] });
  const kiosk = fixture.boot();
  await kiosk.local('settings', { updatePrereleases: true });
  assert.equal((await kiosk.local('update/status')).data.latestVersion, '2026.9.100-beta.10');
  feed.push(release('2026.9.100'));
  assert.equal((await kiosk.local('update/status')).data.latestVersion, '2026.9.100');
});

test('a beta cannot be offered as a stable update even if a release flag is missing', async () => {
  const fixture = createKiosk({ device: { canUpdate: true }, releases: () => [200, release('v2026.8.900-beta')] });
  const kiosk = fixture.boot();
  assert.equal((await kiosk.local('update/status')).data.updateAvailable, false);
  assert.equal((await kiosk.local('update', {})).status, 409);
  assert.deepEqual(fixture.ran, []);
});

test('switching off beta updates during the final network check cancels a beta install', async () => {
  const version = '2026.8.900-beta';
  const fixture = createKiosk({ device: { canUpdate: true }, releases: () => [200, [release(version)]] });
  const kiosk = fixture.boot();
  await kiosk.local('settings', { updatePrereleases: true });
  const pending = kiosk.local('update', { expectedVersion: version });
  await kiosk.local('settings', { updatePrereleases: false });
  assert.equal((await pending).status, 409);
  assert.deepEqual(fixture.ran, []);
});
