'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const script = app => fs.readFileSync(path.join(__dirname, '../installer/windows', app + '.iss'), 'utf8');

test('Windows upgrades target specific files and leave apps closed', () => {
  for (const app of ['kiosk', 'remote']) {
    const source = script(app);
    assert.match(source, /^RestartApplications=no$/mi);
    for (const line of source.match(/^Type:.*$/gmi) || []) {
      assert.match(line, /^Type: (files|dirifempty);/i);
      assert.doesNotMatch(line, /[*?]/);
    }
  }
  assert.match(script('remote'), /^PrivilegesRequired=lowest$/mi);
});

test('Windows firewall rules cover only the kiosk on private and domain networks', () => {
  const rules = script('kiosk').match(/^Filename: .*advfirewall firewall .*#MyAppName.*$/gmi);
  assert.equal(rules.length, 3); // install, upgrade cleanup, uninstall
  for (const rule of rules) {
    assert.match(rule, / dir=in /i);
    assert.ok(rule.includes('program=""{app}\\{#MyAppExe}""'));
  }
  const add = rules.filter(rule => rule.includes(' add rule '));
  assert.equal(add.length, 1);
  assert.match(add[0], / action=allow profile=private,domain protocol=TCP /i);
});
