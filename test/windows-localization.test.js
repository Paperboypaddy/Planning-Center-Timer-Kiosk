'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'windows');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const catalog = read('ServiceTimer.Core/Strings.cs');
const spanish = JSON.parse(read('ServiceTimer.Core/Strings.es.json'));

// Strings.cs uses CallerMemberName for both plain properties and formatted messages.
const messages = [...catalog.matchAll(/public static string (\w+)(\([^)]*\))?\s*=>\s*(?:string\.Format\()?Localize\(("(?:[^"\\]|\\.)*")\)/g)];
const keys = messages.map(([, key]) => key);
const placeholders = text => (text.match(/\{[^{}]*\}/g) ?? []).sort();

function* sources(folder) {
  for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
    const file = path.join(folder, item.name);
    if (item.isDirectory() && !['bin', 'obj'].includes(item.name)) yield* sources(file);
    if (item.isFile() && /\.(cs|xaml)$/.test(item.name) && item.name !== 'Strings.cs') yield [file, read(file)];
  }
}

test('Windows Spanish catalog covers all English messages and preserves format arguments', () => {
  assert.deepEqual(Object.keys(spanish).sort(), [...keys].sort());
  assert.match(read('ServiceTimer.Core/ServiceTimer.Core.csproj'), /<EmbeddedResource Include="Strings\.es\.json"[^>]*WithCulture="false"/);
  for (const [, key, args, literal] of messages) {
    const english = JSON.parse(literal);
    assert.ok(spanish[key].trim(), key);
    if (key !== 'Plan') assert.notEqual(spanish[key], english, key);
    assert.deepEqual(placeholders(spanish[key]), placeholders(english), key);
    assert.doesNotMatch(spanish[key].replace(/\{[^{}]*\}/g, ''), /[{}]/, key);
    const count = args ? args.split(',').length : 0;
    assert.deepEqual(placeholders(english).map(slot => Number(slot.match(/\d+/)[0])), Array.from({ length: count }, (_, i) => i), key);
  }
});

test('Windows control text and accessibility labels are localizable, and identifiers stay stable', () => {
  const used = new Set();
  const products = ['Service Timer', 'Service Timer Remote', 'Planning Center'];
  for (const project of ['Core', 'Controls', 'Remote', 'Kiosk']) {
    for (const [file, source] of sources('ServiceTimer.' + project)) {
      for (const [, key] of source.matchAll(/\bStrings\.(\w+)/g)) {
        if (key === 'Language') continue;
        assert.ok(Object.hasOwn(spanish, key), file + ' references missing ' + key);
        used.add(key);
      }
      if (file.endsWith('.xaml')) {
        assert.doesNotMatch(source, /(?:x:Name|AutomationProperties\.AutomationId|DisplayMemberPath|Tag)="\{x:Bind core:Strings\./, file);
        for (const [, text] of source.matchAll(/\s(?:Text|Content|OnContent|OffContent|Header|Description|Title|Message|PlaceholderText|AutomationProperties\.Name|ToolTipService\.ToolTip)="([^"]*)"/g)) {
          if (text.startsWith('{') || products.includes(text) || ['--:--', '+1 min', '−1 min'].includes(text)) continue;
          assert.fail(file + ' has untranslated text "' + text + '"');
        }
      } else if (project !== 'Core') {
        for (const line of source.split('\n')) {
          if (/^\s*\/\/|AppLog\.Write|FontFamily\("/.test(line)) continue;
          for (const [, text] of line.matchAll(/"([A-Z][a-z]+(?: [^"]*)?)"/g)) {
            if (!products.includes(text) && text !== 'Assets') assert.fail(file + ' has untranslated text "' + text + '"');
          }
        }
      }
    }
  }
  assert.deepEqual(keys.filter(key => !used.has(key)), [], 'Unused translations');
});
