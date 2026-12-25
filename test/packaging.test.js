'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-package-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('versions and packaged JS agree', t => {
  const dir = scratch(t);
  const version = require('../package.json').version;
  for (const file of ['kiosk.iss', 'remote.iss']) assert.ok(read('installer/windows/' + file).includes('#define MyAppVersion "' + version + '"'), file);
  assert.ok(read('windows/Directory.Build.props').includes('<Version>' + version + '</Version>'));
  assert.ok(read('nix/package.nix').includes('version = "' + version + '"'));
  // Apple versions are numbers only, so a beta shares the number of its release.
  assert.ok(read('macos/ServiceTimerMac.xcodeproj/project.pbxproj').includes('MARKETING_VERSION = ' + version.split('-')[0] + ';'));
  for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(root, file), path.join(dir, file));
  execFileSync(process.execPath, [path.join(root, 'nix/computer-dependencies.js'), dir]);
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json')));
  assert.deepEqual(lock.packages[''].dependencies, require('../package.json').dependencies);
  assert.ok(!lock.packages['node_modules/esbuild']);
  assert.ok(!read('server/computer-setup.js').includes('../tv-host'));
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

test('installer retains the paired identity and refuses to replace a partial pair', t => {
  const dir = scratch(t);
  const run = () => execFileSync(process.execPath, [path.join(root, 'kiosk/gen-cert.js'), dir, 'fixture.local'], { stdio: 'pipe' });
  run();
  const cert = path.join(dir, 'kiosk-cert.pem');
  const key = path.join(dir, 'kiosk-key.pem');
  const first = new crypto.X509Certificate(fs.readFileSync(cert));
  assert.ok(first.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(key))));
  run();
  assert.equal(new crypto.X509Certificate(fs.readFileSync(cert)).fingerprint256, first.fingerprint256);
  fs.unlinkSync(key);
  assert.throws(run, /Incomplete kiosk identity/);
  assert.equal(new crypto.X509Certificate(fs.readFileSync(cert)).fingerprint256, first.fingerprint256);
});

test('Caddy installation prefers the distro and converts the fallback key before APT', { skip: process.platform === 'win32' }, t => {
  const dir = scratch(t);
  const install = read('kiosk/install.sh');
  const fragment = install.slice(install.indexOf('if ! command -v caddy'), install.indexOf('# Self-signed certificate'));
  assert.ok(fragment.endsWith('fi\n\n'));
  const script = `set -euo pipefail
    command() { return 1; }
    apt-cache() { return "$available"; }
    apt-get() { echo "$*"; }
    curl() { echo 'synthetic'; }
    gpg() { [[ "$*" == *--dearmor* ]] && cat > "$keyring"; }
    ${fragment.replace('/usr/share/keyrings/', './').replace('/etc/apt/sources.list.d/', './')}`;
  const run = available => execFileSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', available } });
  assert.doesNotMatch(run('0'), /update/);
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.match(run('1'), /update -qq\ninstall -y -qq caddy/);
  assert.equal(fs.readFileSync(path.join(dir, 'caddy-stable-archive-keyring.gpg'), 'utf8'), 'synthetic\n');
});

test('template produces distinct first-boot identities, with no key in the assembled files', t => {
  const dir = scratch(t);
  const unit = read('kiosk/kiosk-first-boot.service');
  assert.match(unit, /Before=caddy.service kiosk-control.service/);
  assert.match(unit, /ExecStart=@NODE_BIN@ @DEST@\/kiosk\/gen-cert.js \/etc\/caddy/);
  const install = read('kiosk/install.sh');
  assert.match(install, /systemctl enable kiosk-first-boot.service\nelse\n  PANEL_HOST/);
  const identities = ['one', 'two'].map(name => {
    const out = path.join(dir, name);
    fs.mkdirSync(out);
    assert.equal(fs.readdirSync(out).length, 0);
    execFileSync(process.execPath, [path.join(root, 'kiosk/gen-cert.js'), out, 'fixture.local']);
    return new crypto.X509Certificate(fs.readFileSync(path.join(out, 'kiosk-cert.pem'))).fingerprint256;
  });
  assert.notEqual(identities[0], identities[1]);
});

test('generated kiosk colors match design/tokens.json', () => {
  assert.deepEqual(require('../design/build').stale(), []);
});
