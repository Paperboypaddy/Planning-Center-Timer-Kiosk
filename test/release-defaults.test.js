'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

for (const [root, scheme] of [['mobile/ios', 'Runner'], ['tvos', 'ServiceTimerTV']]) {
  test(scheme + ' launches and archives Release while tests retain Debug', () => {
    const xml = read(root + '/' + scheme + '.xcodeproj/xcshareddata/xcschemes/' + scheme + '.xcscheme');
    for (const [action, config] of [['Launch', 'Release'], ['Archive', 'Release'], ['Test', 'Debug']]) {
      const tag = xml.match(new RegExp('<' + action + 'Action[^>]*>'))[0];
      assert.ok(tag.includes('buildConfiguration = "' + config + '"'), tag);
    }
  });
}

test('Android device builds default to release bundles for every module', () => {
  const tasks = read('mobile/android/build.gradle.kts').match(/defaultTasks\(([^)]*)\)/)[1];
  for (const module of ['app', 'tv', 'wear']) {
    assert.ok(tasks.includes('":' + module + ':bundleRelease"'));
    assert.match(read('mobile/android/' + module + '/build.gradle.kts'), /getByName\("release"\)\s*\{\s*isDefault = true/);
  }
  assert.doesNotMatch(tasks, /debug|install|publish/i);
});

test('legacy Windows debug signing requires an explicit switch', () => {
  const ps = read('android/build.ps1');
  assert.match(ps, /param\(\[switch\]\$LegacyDebug\)/);
  const normal = ps.split('Set-Location $PSScriptRoot')[0];
  assert.match(normal, /if \(-not \$LegacyDebug\)[\s\S]*build appbundle --release[\s\S]*return/);
  assert.doesNotMatch(normal, /debug\.jks/);
});
