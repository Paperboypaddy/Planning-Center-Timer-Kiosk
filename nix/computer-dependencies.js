'use strict';
// The native TV bundler is never run on a NixOS computer kiosk. Keep the
// published desktop npm cache reproducible without a second dependency lock.
const fs = require('node:fs');
const path = require('node:path');
for (const file of ['package.json', 'package-lock.json']) {
  const target = path.join(process.argv[2], file);
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'));
  delete (manifest.packages?.[''] || manifest).devDependencies.esbuild;
  for (const key in manifest.packages) {
    if (key === 'node_modules/esbuild' || key.startsWith('node_modules/@esbuild/')) {
      if (!manifest.packages[key].dev) throw Error('Desktop code depends on esbuild');
      delete manifest.packages[key];
    }
  }
  fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + '\n');
}
