'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../mobile/lib');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// English source strings are the keys. Parse both quote styles, including
// wrapped key/value pairs, and fail if an entry bypasses this check.
function catalog(file, name) {
  const body = read(file).split('const ' + name + ' = <String, String>{')[1].split('\n};')[0];
  const pairs = [...body.matchAll(/^  (['"])(.*?)\1:\s*(['"])(.*?)\3,$/gm)];
  assert.ok(pairs.length);
  assert.equal(pairs.length, body.match(/^  ['"]/gm).length, file);
  const map = new Map();
  for (const [, , key, , value] of pairs) {
    assert.ok(!map.has(key), 'Duplicate ' + key);
    assert.ok(value.trim(), 'Empty ' + key);
    map.set(key, value);
  }
  return map;
}
const es = catalog('ui/spanish.dart', '_spanish');

test('Spanish phone catalog covers prior UI, generated labels and API errors', () => {
  for (const key of catalog('ui/localization.dart', '_korean').keys()) {
    assert.ok(es.has(key), 'Missing Spanish for ' + key);
  }
  for (const [key, value] of Object.entries(require('../server/errors-es.json'))) {
    assert.equal(es.get(key), value, key);
  }
  const slots = str => (str.match(/\{\w+\}/g) || []).sort();
  for (const [key, value] of es) {
    assert.deepEqual(slots(value), slots(key), key);
    if (!['Bluetooth', 'min'].includes(key)) assert.notEqual(value, key, 'Untranslated ' + key);
  }
});

test('phone UI copy, dialogs, accessibility labels and literal translations have Spanish', () => {
  const constants = new Set(['Service Timer', 'Service Timer · ', 'Service Timer ', 'English', 'Español', 'AMOLED', 'WIFI:', 'GB', 'US', 'AU', 'CA']);
  const files = ['main.dart'];
  for (const dir of ['ui', 'src']) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (name.endsWith('.dart') && !['spanish.dart', 'localization.dart'].includes(name)) files.push(dir + '/' + name);
    }
  }
  const missing = new Set();
  for (const file of files) {
    const source = read(file).replace(/^\s*\/\/.*$/gm, '');
    for (const [, , key] of source.matchAll(/\.(?:tr|phrase)\(\s*(['"])(.*?)\1(?=\s*[,\)])/g)) {
      if (!es.has(key) && !constants.has(key)) missing.add(file + ' ' + key);
    }
    for (const [, , key] of source.matchAll(/(['"])([A-Z][^\n$]*?)\1/g)) {
      if (constants.has(key) || es.has(key) || /['"]/.test(key)) continue;
      // Native identifiers and request verbs are protocol, not interface copy.
      if (file.startsWith('src/') && !key.includes(' ')) continue;
      missing.add(file + ' ' + key);
    }
    if (!file.startsWith('src/')) {
      assert.doesNotMatch(source, /\b(?:Text|Tooltip)\(\s*['"][A-Z][a-z]+/, file);
    }
  }
  assert.deepEqual([...missing], []);
});

test('native phone and watch countdown fallback labels agree with Flutter', () => {
  for (const module of ['app', 'wear']) {
    const strings = language => new Map([...read('../android/' + module + '/src/main/res/values' + language + '/strings.xml')
      .matchAll(/<string name="(timer_\w+)">([^<]+)<\/string>/g)].map(([, key, value]) => [key, value]));
    const spanish = strings('-es');
    const english = strings('');
    assert.ok(english.size);
    for (const [key, text] of english) assert.equal(spanish.get(key), es.get(text), key);
  }
});
