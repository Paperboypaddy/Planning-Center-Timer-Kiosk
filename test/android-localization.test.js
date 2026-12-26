'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = module => path.join(__dirname, '..', 'mobile', 'android', module, 'src', 'main');
const read = file => fs.readFileSync(file, 'utf8');

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(file);
    else if (/\.(xml|java|kt)$/.test(file)) yield file;
  }
}

// Android falls back to values/ for an untranslated key, so a build by
// itself would not notice the English text. Read every string resource file.
function catalog(module, qualifier) {
  const entries = new Map();
  for (const file of files(path.join(source(module), 'res', 'values' + qualifier))) {
    const xml = read(file).replace(/<!--[\s\S]*?-->/g, '');
    const strings = [...xml.matchAll(/<string\s+name="(\w+)">([^<]*)<\/string>/g)];
    assert.equal(strings.length, (xml.match(/<string\b(?!-)/g) || []).length, 'Unparsed string in ' + file);
    for (const [, key, value] of strings) {
      assert.ok(!entries.has(key), 'Duplicate ' + key + ' in ' + file);
      assert.ok(value.trim(), 'Blank ' + key + ' in ' + file);
      entries.set(key, value);
    }
  }
  assert.ok(entries.size, module + qualifier);
  return entries;
}

function parameters(text) {
  const format = /%\d+\$[ds]|%%/g;
  assert.doesNotMatch(text.replace(format, ''), /%/, 'Use indexed arguments in ' + text);
  return (text.match(format) || []).sort();
}

for (const module of ['app', 'tv', 'wear']) {
  test('Android ' + module + ' has full Spanish resources and matching format arguments', () => {
    const en = catalog(module, '');
    const es = catalog(module, '-es');
    assert.deepEqual([...es.keys()].sort(), [...en.keys()].sort());
    for (const [key, value] of en) {
      if (!['Service Timer', 'Service Timer TV'].includes(value)) {
        assert.notEqual(es.get(key), value, 'Untranslated ' + key);
      }
      assert.deepEqual(parameters(es.get(key)), parameters(value), key);
    }
  });

  test('Android ' + module + ' uses defined resources for native UI and accessibility text', () => {
    const en = catalog(module, '');
    for (const file of files(source(module))) {
      const text = read(file);
      // android.R.string (for example, the system Cancel button) is translated by Android.
      for (const [, key] of text.matchAll(/(?:(?<!android\.)\bR\.string\.|@string\/)(\w+)/g)) {
        assert.ok(en.has(key), 'Unknown ' + key + ' in ' + file);
      }
      if (file.endsWith('.xml')) {
        assert.doesNotMatch(text, /android:(?:label|text|hint|description|contentDescription)="[A-Za-z]/, file);
      } else {
        assert.doesNotMatch(text, /\b(?:setText|setHint|setContentTitle|setContentText|setContentDescription|input|button|control|label|sheet|setup)\(\s*"[A-Z]/, file);
        assert.doesNotMatch(text, /(?:\.text|\bstatus)\s*=\s*"[A-Z]/, file);
        if (module === 'tv') {
          assert.doesNotMatch(text, /\bshow\(\w+,\s*"[A-Z]/, file);
          assert.doesNotMatch(text, /\b(?:setTitle|setNegativeButton)\(\s*"[A-Z]/, file);
        }
      }
    }
  });
}

test('phone widget strings retain Korean coverage and arguments', () => {
  const en = catalog('app', '');
  const ko = catalog('app', '-ko');
  for (const [key, value] of en) {
    if (!key.includes('widget')) continue;
    assert.ok(ko.has(key), key);
    assert.deepEqual(parameters(ko.get(key)), parameters(value), key);
  }
});

test('Android TV selects the display language for both the host and external kiosk', () => {
  assert.equal(catalog('tv', '').get('display_language'), 'en');
  assert.equal(catalog('tv', '-es').get('display_language'), 'es');
  const tv = [...files(source('tv'))].filter(f => /\.(kt|java)$/.test(f)).map(read).join('\n');
  assert.match(tv, /globalThis\.TVNativeLanguage = \$language/);
  assert.match(tv, /setLanguage\(engine, app\)\s+engine\.evaluate<Any\?>\(app\.assets/);
  // Enrollment and snapshot requests carry a language and a cancellation check.
  assert.match(tv, /request\("enroll",[^;]*?getString\(R\.string\.display_language\),\s*\(\) ->/);
  assert.match(tv, /request\("snapshot", null,\s*getString\(R\.string\.display_language\),\s*\(\) ->[^;]*?DisplayResponse\.expired\(/);
  assert.match(tv, /setRequestProperty\("Accept-Language", language\)/);
});

test('Wear and older external TV snapshots use the shared Spanish timing labels', () => {
  const display = require('../server/display-es.json');
  for (const module of ['wear', 'tv']) {
    const en = catalog(module, '');
    const es = catalog(module, '-es');
    for (const key of ['mode_automatic', 'mode_on_time', 'mode_full']) {
      assert.equal(es.get(key), display[en.get(key)], module + ' ' + key);
    }
  }
});
