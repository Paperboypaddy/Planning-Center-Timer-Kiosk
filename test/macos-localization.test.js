'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function strings(file) {
  const entries = new Map();
  for (const line of read(file).replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(/^"([^"]+)"\s*=\s*"([^"]*)";$/);
    assert.ok(match, 'Invalid entry in ' + file + ' — ' + line);
    const [, key, value] = match;
    assert.ok(!entries.has(key), 'Duplicate translation for ' + key);
    assert.ok(value.trim(), 'Blank translation for ' + key);
    assert.notEqual(value, key, 'Untranslated ' + key);
    entries.set(key, value);
  }
  return entries;
}

function* sources(dir) {
  for (const file of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const name = path.join(dir, file.name);
    if (file.isDirectory()) yield* sources(name);
    else if (name.endsWith('.swift')) yield name;
  }
}

const dirs = ['macos/Controls', 'macos/Kiosk', 'macos/Remote', 'apple/Shared'];
const swift = dirs.flatMap(dir => [...sources(dir)]);
const es = strings('macos/Controls/es.lproj/Kiosk.strings');

test('each Mac lookup has a Spanish entry with the correct substitution', () => {
  assert.equal(strings('macos/Controls/en.lproj/Kiosk.strings').get('language'), 'en');
  assert.equal(es.get('language'), 'es');
  const used = new Set(['language']);
  for (const file of swift) {
    const code = read(file).replace(/\bfunc kioskText\(/g, 'func lookup(');
    const calls = [...code.matchAll(/\bkioskText\("([^"]+)"\s*([,)])/g)];
    assert.equal(calls.length, (code.match(/\bkioskText\(/g) || []).length, 'Non-literal lookup in ' + file);
    for (const [, key, separator] of calls) {
      const value = es.get(key);
      assert.ok(value, file + ' needs a translation for ' + key);
      const slots = separator === ',' ? 1 : 0;
      assert.equal((key.match(/%@/g) || []).length, slots, key);
      assert.equal((value.match(/%@/g) || []).length, slots, key);
      used.add(key);
    }
  }
  assert.deepEqual([...es.keys()].sort(), [...used].sort(), 'Retired keys should leave the catalog');
});

test('Mac UI literals, menus and accessibility labels go through the catalog', () => {
  const fixed = new Set(['Service Timer', 'Service Timer Remote', 'Planning Center', 'servicetimer://pair?…', '+1 min', '−1 min']);
  for (const file of swift) {
    const raw = /\b(?:Text|Label|Button|CommandMenu|Window|TextField|SecureField|Picker|Section|Menu|LabeledContent|Toggle|Link|ContentUnavailableView|alert|confirmationDialog|accessibilityLabel|navigationTitle)\(\s*"([^"]+)"/g;
    for (const [, label] of read(file).matchAll(raw)) {
      assert.ok(fixed.has(label), file + ' needs a lookup for ' + label);
    }
    assert.doesNotMatch(read(file), /\b(?:withTitle|message|accessibilityDescription):\s*"(?!Service Timer")[A-Z]/, file);
  }
});

test('Mac desktop language reaches the JS host, the remote and the callback page', () => {
  assert.match(read('apple/Host/HostRuntime.swift'), /setObject\(KioskStrings\.language, forKeyedSubscript: "TVNativeLanguage"[\s\S]*context\.evaluateScript\(source\)/);
  assert.match(read('macos/Controls/KioskConnection.swift'), /setValue\(KioskStrings\.language, forHTTPHeaderField: "Accept-Language"\)/);
  const callback = read('macos/Controls/PlanningCenterSignIn.swift');
  assert.match(callback, /html lang="\\\(KioskStrings\.language\)"/);
  for (const app of ['Kiosk', 'Remote']) {
    const usage = strings('macos/' + app + '/es.lproj/InfoPlist.strings');
    assert.ok(usage.get('NSLocalNetworkUsageDescription'), app);
  }
});

test('Mac status labels match the shared Spanish display', () => {
  const display = require('../server/display-es.json');
  for (const [key, value] of es) {
    if (Object.hasOwn(display, key)) assert.equal(value, display[key], key);
  }
});
