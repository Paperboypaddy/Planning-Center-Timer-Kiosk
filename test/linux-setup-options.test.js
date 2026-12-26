'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const installer = fs.readFileSync(path.join(__dirname, '../kiosk/install.sh'), 'utf8');
const linux = { skip: process.platform !== 'linux' };

// Only run the settings and port drop-in sections, in a private directory.
function settings(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-ports-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, 'settings');
  const drop = path.join(cwd, 'unit.d/ports.conf');
  const script = [
    'set -euo pipefail',
    'fail() { echo "$1" >&2; exit 1; }',
    'SETTINGS=settings; drop=unit.d; REPO=example/kiosk',
    installer.match(/^valid_port\(\)[\s\S]+?(?=^# --- What this computer)/m)[0],
    installer.match(/^if \[\[ ! -f "\$SETTINGS"[\s\S]+?(?=^# A phone can choose)/m)[0],
    installer.match(/^drop=.+\n([\s\S]+?)(?=^# --- What older releases)/m)[1],
  ].join('\n');
  assert.doesNotMatch(script, /\/etc\/|^\s*systemctl|apt-get|curl/m);
  return (env = {}, previous) => {
    if (previous === undefined) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, previous);
    const result = spawnSync('bash', ['-c', script], {
      cwd, encoding: 'utf8', env: { PATH: process.env.PATH, old_port: '', ...env },
    });
    return {
      ...result,
      config: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
      capability: fs.existsSync(drop) ? fs.readFileSync(drop, 'utf8') : null,
    };
  };
}

test('dedicated setup keeps 8443 first and grants low-port access only below 1024', linux, t => {
  const run = settings(t);
  for (const port of [1, 443, 999, 1000, 1023, 1024, 8443, 65535]) {
    const result = run({ KIOSK_PANEL_PORT: String(port) });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.config.split('\n')[1], 'SERVICE_TIMER_PORTS=8443' + (port === 8443 ? '' : ',' + port));
    assert.equal(result.capability, port < 1024 ? '[Service]\nAmbientCapabilities=CAP_NET_BIND_SERVICE\n' : null);
  }
  assert.match(run({ old_port: '1001' }).capability, /CAP_NET_BIND_SERVICE/);
  assert.equal(run({ old_port: '99999' }).capability, null);
});

test('explicit bad ports stop setup before writing settings', linux, t => {
  const run = settings(t);
  for (const port of ['0', '080', '-1', '1.5', '65536', '8443,443', 'abc']) {
    const result = run({ KIOSK_PANEL_PORT: port });
    assert.equal(result.status, 1, port);
    assert.match(result.stderr, /KIOSK_PANEL_PORT/);
    assert.equal(result.config, null);
  }
});

test('repeat setup honors the saved list and explains how to change it', linux, t => {
  const run = settings(t);
  const previous = 'SERVICE_TIMER_PORTS="8443, 1023, 9443"\nSERVICE_TIMER_SETUP=off\n';
  const kept = run({ KIOSK_PANEL_PORT: '8443', KIOSK_SETUP: 'auto' }, previous);
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(kept.config, previous);
  assert.match(kept.stdout, /Keeping settings/);
  assert.match(kept.capability, /CAP_NET_BIND_SERVICE/);
  const changed = run({}, previous + 'SERVICE_TIMER_PORTS=8443\n');
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(changed.capability, null);
});

// Stop before release lookup even on a regression. No package installation,
// actual systemd calls, downloads, or reads from a kiosk's data directory.
function preview(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-preview-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text, { mode: 0o700 });
  const prefix = installer.split('# --- Which release')[0]
    .replaceAll('/etc/os-release', './os-release')
    .replaceAll('/run/systemd/system', './running')
    .replaceAll('/etc/default/service-timer', './settings')
    .replaceAll('/var/lib/kiosk', './data')
    .replaceAll('/etc/caddy/kiosk-key.pem', './key');
  assert.doesNotMatch(prefix, /apt-get install|systemctl (?:stop|start|disable)|curl -fsSL -o/);
  write('install.sh', prefix + '\nexit 99\n');
  write('systemctl', '#!/bin/sh\necho "$*" >> calls\n[ "$*" = "is-enabled --quiet lightdm" ]\n');
  write('dpkg', '#!/bin/sh\nif [ "$1" = --print-architecture ]; then echo "$ARCH"; else [ "$2" = "$4" ]; fi\n');
  for (const tool of ['curl', 'apt-get']) write(tool, '#!/bin/sh\necho unexpected >> calls\nexit 1\n');
  write('os-release', 'ID=debian\nVERSION_ID=13\n');
  fs.mkdirSync(path.join(cwd, 'running'));
  // Expose the shell utilities the preview uses, without any other host tools.
  for (const tool of ['cat', 'dirname']) fs.symlinkSync('/usr/bin/' + tool, path.join(cwd, tool));
  const run = (env = {}, args = ['--check']) => {
    write('calls', '');
    const result = spawnSync('/bin/bash', ['install.sh', ...args], {
      cwd, encoding: 'utf8', env: { PATH: cwd, ARCH: 'amd64', KIOSK_STATE: 'progress', ...env },
    });
    assert.ok(!fs.existsSync(path.join(cwd, 'progress.new')) && !fs.existsSync(path.join(cwd, 'progress')));
    const calls = fs.readFileSync(path.join(cwd, 'calls'), 'utf8');
    assert.doesNotMatch(calls, /^(?!is-enabled --quiet |$)/m);
    return { ...result, calls };
  };
  return { run, write, cwd };
}

test('installer preview reports login screen and network choices without root or downloads', linux, t => {
  const { run, write } = preview(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /debian 13 \(amd64\)/);
  assert.match(result.stdout, /login screen \(lightdm\)/);
  assert.match(result.stdout, /No nmcli/);
  assert.match(result.stdout, /No changes made/);
  assert.doesNotMatch(result.stdout, /gdm3|sddm/);
  write('nmcli', '#!/bin/sh\nexit 1\n');
  write('settings', 'SERVICE_TIMER_PORTS=8443\n');
  write('os-release', 'ID=ubuntu\nVERSION_ID=24.04\n');
  const update = run({ ARCH: 'arm64' });
  assert.equal(update.status, 0, update.stderr);
  assert.match(update.stdout, /ubuntu 24.04 \(arm64\)/);
  assert.match(update.stdout, /keeps .*settings/);
  assert.doesNotMatch(update.stdout, /No nmcli/);
});

test('installer preview gives a reason for unsupported systems and missing prerequisites', linux, t => {
  const { run, write, cwd } = preview(t);
  function fails(env, reason) {
    const result = run(env);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
    assert.equal(result.calls, '');
  }
  fails({ ARCH: 'armhf' }, /64-bit/);
  fails({ KIOSK_PANEL_PORT: '65536' }, /KIOSK_PANEL_PORT/);
  fails({ KIOSK_SETUP: 'wifi' }, /KIOSK_SETUP/);
  fails({ KIOSK_STAGE_IMAGE: 'yes' }, /KIOSK_STAGE_IMAGE/);
  fails({ KIOSK_DEB: 'missing.deb' }, /readable package/);
  fails({ KIOSK_VERSION: 'latest' }, /KIOSK_VERSION/);
  write('os-release', 'ID=debian\nVERSION_ID=12\n');
  fails({}, /debian 13/);
  write('os-release', 'ID=raspbian\nVERSION_ID=13\n');
  fs.rmdirSync(path.join(cwd, 'running'));
  fails({}, /systemd/);
  assert.equal(run({ KIOSK_STAGE_IMAGE: '1' }).status, 0);
  write('key', 'synthetic');
  fails({ KIOSK_STAGE_IMAGE: '1' }, /never a kiosk/);
});

test('installer help and argument errors never enter installation', linux, t => {
  const { run } = preview(t);
  for (const args of [['--help'], ['-h'], ['--unknown'], ['--check', 'extra']]) {
    const result = run({}, args);
    assert.equal(result.status, args.length === 1 && args[0] !== '--unknown' ? 0 : 2);
    assert.match(result.stdout + result.stderr, /Usage: bash install.sh/);
    assert.equal(result.calls, '');
  }
});

test('a downloaded installer ignores unrelated projects and reads the latest stable tag', linux, t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-version-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'kiosk'));
  const manifest = path.join(cwd, 'package.json');
  const lookup = installer.match(/^# --- Which release[\s\S]+?(?=^# The updater of an older kiosk)/m)[0];
  const script = [
    'set -euo pipefail',
    'fail() { echo "$1" >&2; exit 1; }',
    'curl() { [[ "$*" == *"example/kiosk/releases/latest" && -n "$latest" ]] && echo "$latest"; }',
    lookup,
    'echo "$VERSION"',
  ].join('\n');
  const resolve = (latest, version = '') => spawnSync('bash', ['-c', script], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, SOURCE: './kiosk', KIOSK_VERSION: version,
      SERVICE_TIMER_UPDATE_REPO: 'example/kiosk', latest },
  });
  fs.writeFileSync(manifest, '{\n  "name": "other",\n  "version": "1.0.0",\n  "private": true\n}\n');
  assert.equal(resolve('{\n  "tag_name": "v2026.12.2500",\n  "draft": false\n}').stdout.trim(), '2026.12.2500');
  assert.equal(resolve('{"id":4,"tag_name":"2026.12.2600"}').stdout.trim(), '2026.12.2600');
  for (const latest of ['', '{}', '{"tag_name":"next"}']) assert.equal(resolve(latest).status, 1);
  fs.copyFileSync(path.join(__dirname, '../package.json'), manifest);
  assert.equal(resolve('').stdout.trim(), require('../package.json').version);
  assert.equal(resolve('', '2026.12.2501-beta').stdout.trim(), '2026.12.2501-beta');
});

test('only a normal installation starts the kiosk and offers a readiness check', linux, () => {
  const start = installer.slice(installer.indexOf('# --- Start '));
  assert.match(start, /^# --- Start /);
  // Only builtins and our stand-ins can run. No system service is touched.
  const script = [
    'set -euo pipefail',
    'managers=(lightdm)',
    'systemctl() {',
    '  echo "systemctl $*"',
    '  if [[ "$staged" == 1 && "$1" != is-enabled && "$1" != --no-reload ]]; then return 1; fi',
    '  if [[ "$*" == "restart service-timer-kiosk" ]]; then return "$restart"; fi',
    '}',
    'report() { echo "$1 $2 $3"; }',
    start,
  ].join('\n');
  const run = (staged, restart = '0') => spawnSync('/bin/bash', ['-c', script], {
    encoding: 'utf8', env: { PATH: '/dev/null', staged, restart },
  });
  const image = run('1');
  assert.equal(image.status, 0, image.stderr);
  assert.match(image.stdout, /--no-reload disable lightdm/);
  assert.match(image.stdout, /--no-reload enable --quiet service-timer-kiosk/);
  assert.match(image.stdout, /done 100 The image is ready/);
  assert.doesNotMatch(image.stdout, /daemon-reload|systemctl stop|restart|service-timer-status|Scan kiosk QR/);
  const failed = run('0', '1');
  assert.equal(failed.status, 1, failed.stderr);
  assert.doesNotMatch(failed.stdout, /done 100/);
  const normal = run('0');
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /systemctl stop lightdm\nsystemctl daemon-reload\nsystemctl enable --quiet service-timer-kiosk/);
  assert.match(normal.stdout, /restart service-timer-kiosk\ndone 100/);
  assert.doesNotMatch(normal.stdout, /is running/);
  assert.match(normal.stdout, /service-timer-status/);
  assert.match(normal.stdout, /Scan kiosk QR/);
  assert.match(normal.stdout, /Set up a kiosk without a screen/);
});
