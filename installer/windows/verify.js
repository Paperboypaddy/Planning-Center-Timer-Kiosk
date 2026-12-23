'use strict';

// Run after electron-builder and before Inno Setup. Read the packaged bytes,
// not the staging directory, and check each server and web source file.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '../..');
const app = path.join(root, 'app');
const appRequire = createRequire(path.join(app, 'package.json'));
const asar = appRequire('@electron/asar');
const { path7za } = appRequire('7zip-bin');
const { execFileSync } = require('node:child_process');
const dist = path.join(app, 'dist');
const archive = path.join(dist, 'win-unpacked/resources/app.asar');

function checkPE(file, x64) {
  const fd = fs.openSync(path.join(dist, file), 'r');
  try {
    const header = Buffer.alloc(64);
    fs.readSync(fd, header, 0, 64, 0);
    assert.equal(header.readUInt16LE(), 0x5a4d);
    fs.readSync(fd, header, 0, 6, header.readUInt32LE(60));
    assert.equal(header.readUInt32LE(), 0x4550);
    if (x64) assert.equal(header.readUInt16LE(4), 0x8664);
  } finally { fs.closeSync(fd); }
}

function verify(relative, source = root) {
  const file = path.join(source, relative);
  if (fs.statSync(file).isDirectory()) {
    for (const name of fs.readdirSync(file)) verify(path.join(relative, name), source);
  } else {
    assert.ok(asar.extractFile(archive, path.normalize(relative)).equals(fs.readFileSync(file)), 'Outdated payload: ' + relative);
  }
}
checkPE('Planning-Center-Kiosk.exe', false);
checkPE('win-unpacked/Planning Center Kiosk.exe', true);
// The portable wrapper embeds a solid 7z payload. Confirm that the archive
// we are about to inspect is the one actually shipped in the executable.
const embedded = execFileSync(path7za, [
  'x', '-so', path.join(dist, 'Planning-Center-Kiosk.exe'), 'resources/app.asar',
], { maxBuffer: fs.statSync(archive).size + 1024 * 1024 });
assert.ok(embedded.equals(fs.readFileSync(archive)), 'Portable archive differs from win-unpacked');
for (const name of ['server', 'public', 'kiosk/gen-cert.js']) verify(name);
for (const name of ['main.js', 'build/icon.ico']) verify(name, app);
assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, require('../../package.json').version);
console.log('PASS portable PE, embedded ASAR, x64 runtime, app version, icon, server, certificate helper and web payload');
