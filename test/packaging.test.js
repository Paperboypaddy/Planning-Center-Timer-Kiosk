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

test('an older Linux kiosk can update to the package', () => {
  // The updater of the older releases runs this script from the tarball.
  assert.ok(fs.statSync(path.join(root, 'kiosk/install.sh')).mode & 0o100);
  const install = read('kiosk/install.sh');
  const release = read('.github/workflows/release.yml');
  assert.ok(release.includes('sha256sum planningcenter-timer-kiosk.tar.gz > checksums.txt'));
  assert.ok(release.includes('sha256sum *.deb > checksums-linux.txt') && install.includes('checksums-linux.txt'));
  // Jobs that run other people's code cannot change a release.
  assert.match(release, /^permissions:\n  contents: read$/m);
  for (const job of release.split(/^  (?=[\w-]+:$)/m)) {
    if (job.includes('contents: write')) assert.doesNotMatch(job, /npm|cargo|dotnet|xcodebuild|build-windows\.ps1/);
  }
  // The version comes from package.json with sed, as there is no Node.js.
  assert.match(read('package.json'), /^  "version": "[^"]+",$/m);
});

test('the Linux kiosk account can start one updater only', () => {
  const rules = read('linux/data/kiosk.rules');
  let rule;
  new Function('polkit', rules)({ addRule: value => { rule = value; }, Result: { YES: 'yes', NOT_HANDLED: 'ask' } });
  const ask = (id, unit, verb = 'start', user = 'kiosk') => rule({ id, lookup: name => ({ unit, verb })[name] }, { user });
  const units = 'org.freedesktop.systemd1.manage-units';
  assert.equal(ask(units, 'service-timer-update@2026.8.5-beta.2.service'), 'yes');
  assert.equal(ask('org.freedesktop.login1.reboot'), 'yes');
  for (const unit of ['ssh.service', 'service-timer-update@.service', 'service-timer-update@1.2.3 x.service', 'x-service-timer-update@1.2.3.service',
    'service-timer-update@1.2.3-../a.service']) assert.equal(ask(units, unit), 'ask', unit);
  assert.equal(ask(units, 'service-timer-update@1.2.3.service', 'stop'), 'ask');
  assert.equal(ask(units, 'service-timer-update@1.2.3.service', 'start', 'other'), 'ask');
  assert.equal(ask('org.freedesktop.login1.power-off'), 'ask');
  // Wi-Fi and the kiosk's own hotspot, but not the rest of NetworkManager.
  for (const id of ['network-control', 'wifi.share.open', 'wifi.share.protected']) assert.equal(ask('org.freedesktop.NetworkManager.' + id), 'yes', id);
  for (const id of ['settings.modify.hostname', 'settings.modify.global-dns', 'enable-disable-network', 'reload']) assert.equal(ask('org.freedesktop.NetworkManager.' + id), 'ask', id);
});

test('generated kiosk colors match design/tokens.json', () => {
  assert.deepEqual(require('../design/build').stale(), []);
});
