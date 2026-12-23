'use strict';

// Use the same payload for the Windows build and local cross-packaging checks.
// The destination is the ignored staging area of a disposable build checkout.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const app = path.join(root, 'app');
for (const dir of ['server', 'public']) {
  fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true });
}
fs.mkdirSync(path.join(app, 'kiosk'), { recursive: true });
fs.copyFileSync(path.join(root, 'kiosk/gen-cert.js'), path.join(app, 'kiosk/gen-cert.js'));
execFileSync(process.execPath, [path.join(app, 'gen-icon.js'), path.join(app, 'build/icon.ico')], { stdio: 'inherit' });
