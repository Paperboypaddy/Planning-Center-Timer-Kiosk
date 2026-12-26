'use strict';

// Set the release version everywhere it is written: YYYY.M.DNN, where D is the
// day of the month and NN counts that day's releases from 00 (2026.12.2500,
// then 2026.12.2501 for a same-day hotfix). No leading zeros on the month or
// day, because semver (npm, Cargo) rejects them. Phone, watch and TV apps have
// their own version numbers.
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

function bump(root, suffix, date = new Date()) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const current = JSON.parse(read('package.json')).version;
  const next = nextVersion(current, date, suffix);
  const edits = [
    ['package.json', /("version": ")[^"]+/],
    // The lockfile repeats the root version twice, both before any dependency.
    ['package-lock.json', /("version": ")[^"]+/],
    ['package-lock.json', /("packages": \{\s*"": \{[^}]*?"version": ")[^"]+/],
    ['installer/windows/kiosk.iss', /(#define MyAppVersion ")[^"]+/],
    ['installer/windows/remote.iss', /(#define MyAppVersion ")[^"]+/],
    ['windows/Directory.Build.props', /(<Version>)[^<]+/],
    ['linux/Cargo.toml', /(^version = ")[^"]+/m],
    ['linux/Cargo.lock', /(name = "service-timer"\r?\nversion = ")[^"]+/],
    ['nix/package.nix', /(\n  version = ")[^"]+/],
    // Apple versions are numbers only, so a beta shares the number of its release.
    ['macos/ServiceTimerMac.xcodeproj/project.pbxproj', /(MARKETING_VERSION = )[^;]+/g, next.split('-')[0]],
  ];
  for (const [file, pattern, value = next] of edits) {
    const text = read(file);
    if (text.search(pattern) < 0) throw new Error(`no version found in ${file}`);
    fs.writeFileSync(path.join(root, file), text.replace(pattern, `$1${value}`));
  }
  return next;
}

if (require.main === module) {
  console.log(bump(path.join(__dirname, '..'), process.argv[2]));
}

module.exports = { bump, nextVersion };
