'use strict';

// Set the release version everywhere it is written: YYYY.M.DNN, where D is the
// day of the month and NN counts that day's releases from 00 (2026.12.2500,
// then 2026.12.2501 for a same-day hotfix). No leading zeros on the month or
// day, because semver (npm, electron-builder) rejects them.
//
// Usage: npm run bump            (stable)
//        npm run bump -- beta    (adds -beta)

const fs = require('fs');
const path = require('path');

function nextVersion(current, date = new Date(), suffix = '') {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  let n = 0;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(current));
  if (m && Number(m[1]) === year && Number(m[2]) === month && Math.floor(Number(m[3]) / 100) === day) {
    n = (Number(m[3]) % 100) + 1;
  }
  if (n > 99) throw new Error('more than 100 releases in one day');
  return `${year}.${month}.${day * 100 + n}${suffix ? `-${suffix}` : ''}`;
}

function bump(root, suffix) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const current = JSON.parse(read('package.json')).version;
  const next = nextVersion(current, new Date(), suffix);
  const edits = [
    ['package.json', /("version": ")[^"]+/],
    ['app/package.json', /("version": ")[^"]+/],
    // The lockfile repeats the root version twice, both before any dependency.
    ['package-lock.json', /("version": ")[^"]+/],
    ['package-lock.json', /("packages": \{\s*"": \{[^}]*?"version": ")[^"]+/],
    ['installer/windows/kiosk.iss', /(#define MyAppVersion ")[^"]+/],
    ['nix/package.nix', /(\n  version = ")[^"]+/],
  ];
  for (const [file, pattern] of edits) {
    const text = read(file);
    if (!pattern.test(text)) throw new Error(`no version found in ${file}`);
    fs.writeFileSync(path.join(root, file), text.replace(pattern, `$1${next}`));
  }
  return next;
}

if (require.main === module) {
  console.log(bump(path.join(__dirname, '..'), process.argv[2]));
}

module.exports = { nextVersion };
