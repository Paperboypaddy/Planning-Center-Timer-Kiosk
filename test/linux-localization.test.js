'use strict';

const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const src = join(__dirname, '..', 'linux', 'src');
const read = file => readFileSync(join(src, file), 'utf8').split(/#\[cfg\(test\)\]\s*(?:pub )?mod tests\b/)[0];
const catalog = read('i18n.rs');
const ui = readdirSync(join(src, 'ui'), { recursive: true }).filter(file => file.endsWith('.rs')).map(file => ['ui/' + file, read('ui/' + file)]);
// rustfmt wraps long match arms in braces and long macro calls over several lines.
const literals = [...catalog.matchAll(/^\s*"([^"]+)"\s*=>\s*(?:\{\s*)?"([^"]*)"\s*[,}]/gm)].map(([, en, es]) => [en, es]);
const messages = new Map(literals);

test('Linux has Spanish for every app label and native error', () => {
  assert.equal(messages.size, literals.length, 'Duplicate translation key');
  for (const [en, es] of messages) {
    assert.ok(es.trim(), 'Empty Spanish for ' + en);
    if (!['−1 min', '+1 min'].includes(en)) assert.notEqual(es, en, 'Untranslated ' + en);
  }
  const needed = new Set();
  for (const source of [...ui.map(([, source]) => source), read('options.rs')]) {
    for (const [, key] of source.matchAll(/\btr\(\s*"([^"]+)"\s*\)/g)) needed.add(key);
  }
  // The native host and installer supply these strings at runtime.
  // The network listener sends its own protocol errors outside the UI.
  const local = read('host/mod.rs').replace(/fn dispatch\([\s\S]*?async fn ask\(/, '');
  for (const source of [local, read('host/identity.rs'), read('host/commands.rs')]) {
    for (const [, key] of source.matchAll(/"([A-Z][^"\\{]+\.)"/g)) needed.add(key);
  }
  const installer = read('../../kiosk/install.sh');
  for (const [, key] of installer.matchAll(/(?:fail |report \S+ \d+ )"([^"$]+)"/g)) needed.add(key);
  for (const key of needed) assert.ok(messages.has(key), 'Missing Linux Spanish for ' + key);
  assert.deepEqual([...messages.keys()].filter(key => !needed.has(key)), [], 'Unused Linux messages');
});

test('Linux translated templates keep all named values', () => {
  const templates = [...catalog.matchAll(/message!\(\s*(\w+)\(([^)]+)\),\s*"([^"]*)",\s*"([^"]*)"\s*\);/g)];
  assert.ok(templates.length);
  assert.equal(templates.length, catalog.match(/message!\(/g).length, 'Malformed translation template');
  for (const [, name, args, en, es] of templates) {
    assert.notEqual(es, en, name);
    for (const text of [en, es]) {
      const values = [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
      assert.deepEqual(values, args.split(/,\s*/).sort(), name);
    }
  }
});

test('Linux UI literals go through the catalog', () => {
  // Keep the protocol, fonts, identifiers and brands in their original form.
  const fixed = new Set(['Service Timer', 'Planning Center', 'ProPresenter', 'Wi-Fi', 'Inter 11',
    'Adwaita Sans, Inter, Cantarell, Ubuntu, sans-serif', 'ServiceTimerKioskScreen',
    'GET', 'POST', 'PATH', 'WAYLAND_DISPLAY', 'S256', 'openid services', 'a valid condition']);
  for (const [file, source] of ui) {
    const code = source.replace(/^\s*\/\/.*$/gm, '').replace(/\btr\(\s*"[^"]+"\s*\)/g, '')
      .replace(/eprintln!\(.*\);/g, '');
    for (const [, value] of code.matchAll(/"((?:[^"\\]|\\.)*)"/gs)) {
      if (fixed.has(value) || /^(?:\.kiosk,|<!doctype |HTTP\/1\.1 |GET \/api\/)/.test(value)) continue;
      assert.doesNotMatch(value, /^[A-Z]|[a-z] [a-z]/, file + ' needs translation for ' + value);
    }
  }
});

test('Linux desktop metadata and sign-in page use the UI language', () => {
  const desktop = read('../data/com.paperboypaddy.ServiceTimer.desktop');
  for (const field of ['Comment', 'Keywords']) {
    assert.match(desktop, new RegExp('^' + field + '\\[es\\]=\\S+', 'm'));
  }
  assert.ok(read('ui/signin.rs').includes('lang=\\"{language}\\"'));
  const host = read('host/js.rs');
  assert.match(host, /globals\.set\("TVNativeLanguage", crate::i18n::language\(\)\)[\s\S]*eval_with_options.*BUNDLE/);
});
