'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('every package has the same version', () => {
  const version = require('../package.json').version;
  for (const file of ['kiosk.iss', 'remote.iss']) assert.ok(read('installer/windows/' + file).includes('#define MyAppVersion "' + version + '"'), file);
  assert.ok(read('windows/Directory.Build.props').includes('<Version>' + version + '</Version>'));
  assert.ok(read('nix/package.nix').includes('version = "' + version + '"'));
  // Apple versions are numbers only, so a beta shares the number of its release.
  assert.ok(read('macos/ServiceTimerMac.xcodeproj/project.pbxproj').includes('MARKETING_VERSION = ' + version.split('-')[0] + ';'));
  assert.match(read('linux/Cargo.toml'), new RegExp('^version = "' + version.replaceAll('.', '\\.') + '"$', 'm'));
  assert.ok(read('linux/Cargo.lock').replaceAll('\r', '').includes('name = "service-timer"\nversion = "' + version + '"'));
  assert.equal(require('../package-lock.json').version, version);
});

test('the Windows kiosk upgrades the older app and the remote is separate', () => {
  const kiosk = read('installer/windows/kiosk.iss');
  const remote = read('installer/windows/remote.iss');
  const id = '{A4F90B3D-06E3-4F21-B383-B6DB22ED16C4}';
  assert.ok(kiosk.includes('AppId={' + id));
  assert.match(kiosk, /^OutputBaseFilename=KioskSetup\r?$/m);
  assert.match(remote, /^OutputBaseFilename=ServiceTimerRemoteSetup\r?$/m);
  assert.ok(!remote.includes(id));
  // Setup may run as administrator, so it never starts either app.
  for (const script of [kiosk, remote]) assert.doesNotMatch(script, /postinstall|Filename: "\{app\}[^\n]*Flags:/);
});

test('generated kiosk colors match design/tokens.json', () => {
  assert.deepEqual(require('../design/build').stale(), []);
});
