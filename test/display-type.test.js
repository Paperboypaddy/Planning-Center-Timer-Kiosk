'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

test('panel points to the local timer and offers no Live layout controls', () => {
  const html = readFileSync(require.resolve('../public/index.html'), 'utf8');
  assert.match(html, /href="\/timer.html"/);
  assert.doesNotMatch(html, /remote-start|default-display-type|url-template/);
});
