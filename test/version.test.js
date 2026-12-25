'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { bump, nextVersion } = require('../scripts/bump-version');
const { compareVersions } = require('../tv-host/linux/update');

const xmas = new Date(2026, 11, 25);

test('nextVersion builds YYYY.M.DNN and counts same-day releases', () => {
  assert.equal(nextVersion('2026.8.5-beta.2', xmas), '2026.12.2500');
  assert.equal(nextVersion('2026.12.2500', xmas), '2026.12.2501');
  assert.equal(nextVersion('2026.12.2409', xmas), '2026.12.2500');
  assert.equal(nextVersion('2026.12.2500', new Date(2027, 0, 5)), '2027.1.500');
  assert.equal(nextVersion('2026.8.5', xmas, 'beta'), '2026.12.2500-beta');
  assert.throws(() => nextVersion('2026.12.2599', xmas));
});

test('DNN versions order correctly, including against old YYYY.M.D tags', () => {
  assert.equal(compareVersions('2026.12.2501', '2026.12.2500'), 1);
  assert.equal(compareVersions('2026.12.1000', '2026.12.901'), 1);
  assert.equal(compareVersions('2026.12.2500', '2026.8.5'), 1);
});

test('bump sets every file that must match', t => {
  const root = path.resolve(__dirname, '..');
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'service-timer-bump-'));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  // The files that packaging.test.js compares with package.json.
  const files = ['package.json', 'package-lock.json', 'installer/windows/kiosk.iss', 'installer/windows/remote.iss', 'windows/Directory.Build.props',
    'linux/Cargo.toml', 'linux/Cargo.lock', 'nix/package.nix', 'macos/ServiceTimerMac.xcodeproj/project.pbxproj'];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(copy, file));
  }
  const old = require('../package.json').version;
  assert.equal(bump(copy, 'beta', new Date(2031, 4, 7)), '2031.5.700-beta');
  for (const file of files) {
    const text = fs.readFileSync(path.join(copy, file), 'utf8');
    assert.ok(text.includes(file.startsWith('macos/') ? 'MARKETING_VERSION = 2031.5.700;' : '2031.5.700-beta'), file);
    assert.ok(!text.includes(old), file + ' still has the old version');
  }
});
