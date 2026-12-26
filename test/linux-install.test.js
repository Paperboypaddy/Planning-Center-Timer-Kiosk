'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const haveDpkg = process.platform === 'linux' && spawnSync('dpkg-deb', ['--version']).status === 0;

// Exercise only the checks before apt. No root, system services or network.
function fixture(t) {
  const script = fs.readFileSync(path.join(__dirname, '../kiosk/install.sh'), 'utf8');
  const release = script.match(/# --- Which release [\s\S]+?(?=\n# The updater of an older kiosk)/)[0];
  const checks = script.match(/# --- The package [\s\S]+?(?=\nreport installing 60 )/)[0];
  assert.doesNotMatch(release + checks, /apt-get|systemctl|systemd-run/);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-install-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, value) => fs.writeFileSync(path.join(cwd, name), value);
  for (const dir of ['data/tls', 'caddy', 'pkg/DEBIAN']) fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  fs.chmodSync(path.join(cwd, 'pkg/DEBIAN'), 0o755);
  function build(version, arch = 'amd64', name = 'service-timer') {
    write('pkg/DEBIAN/control', [
      'Package: ' + name, 'Architecture: ' + arch, 'Version: ' + version,
      'Maintainer: Test <test@example.invalid>', 'Description: empty test package', ''
    ].join('\n'));
    execFileSync('dpkg-deb', ['--root-owner-group', '--build', 'pkg', 'test.deb'], { cwd });
    return createHash('sha256').update(fs.readFileSync(path.join(cwd, 'test.deb'))).digest('hex');
  }
  function run(options = {}, error) {
    const result = spawnSync('bash', ['-c', `
      set -euo pipefail
      WORK="$(mktemp -d ./work.XXXXXX)"
      fail() { echo "$1" >&2; exit 1; }
      report() { :; }
      curl() {
        if [[ "$4" == */checksums-linux.txt ]]; then
          cp checksums "$3"
          [[ -z "$interrupted" ]]
        else
          cp test.deb "$3"
        fi
      }
      ${release}
      ${checks.replaceAll('/etc/caddy', './caddy')}
    `], {
      cwd, encoding: 'utf8',
      env: { PATH: process.env.PATH, DATA: './data', SOURCE: './data', ARCH: 'amd64',
        KIOSK_VERSION: '1.2.3', staged: '0', interrupted: '', ...options }
    });
    assert.equal(result.status, error ? 1 : 0, result.stderr);
    if (error) assert.match(result.stderr, error);
  }
  return { build, run, write };
}

test('Linux downloads need a complete manifest with one exact checksum', { skip: !haveDpkg }, t => {
  const { build, write, run } = fixture(t);
  const digest = build('1.2.3');
  const line = digest + '  service-timer_1.2.3_amd64.deb\n';
  write('checksums', line + line.replace('amd64', 'arm64'));
  run();
  run({ interrupted: '1' }, /no Linux package/);
  write('checksums', line + line);
  run({}, /exactly one checksum/);
  write('checksums', line.replace('1.2', '1-2'));
  run({}, /exactly one checksum/);
  write('checksums', line.replace(digest, '0'.repeat(64)));
  run({}, /download is damaged/);
});

test('Linux checks the local package name, architecture and Debian beta version', { skip: !haveDpkg }, t => {
  const { build, run } = fixture(t);
  const local = { KIOSK_DEB: 'test.deb' };
  build('1.2.3~beta.2');
  run({ ...local, KIOSK_VERSION: '' });
  run({ ...local, KIOSK_VERSION: '1.2.3-beta.2' });
  run(local, /package does not match/);
  build('1.2.3', 'arm64');
  run(local, /package does not match/);
  build('1.2.3', 'amd64', 'other');
  run(local, /package does not match/);
});

test('Linux migration requires a complete identity and prefers the current pair', { skip: !haveDpkg }, t => {
  const { build, write, run } = fixture(t);
  const local = { KIOSK_DEB: 'test.deb' };
  build('1.2.3');
  write('caddy/kiosk-key.pem', 'old key');
  run(local, /Restore the matching/);
  write('caddy/kiosk-cert.pem', 'old certificate');
  run(local);
  write('data/tls/kiosk-cert.pem', 'current certificate');
  run(local, /Restore the matching/);
  write('data/tls/kiosk-key.pem', '');
  run(local, /Restore the matching/);
  write('data/tls/kiosk-key.pem', 'current key');
  write('caddy/kiosk-key.pem', '');
  run(local);
  run({ ...local, staged: '1' }, /never a kiosk/);
});
