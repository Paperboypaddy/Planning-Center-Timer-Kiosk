'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { nextVersion } = require('../scripts/bump-version');
const { compareVersions } = require('../server/update');

const xmas = new Date(2026, 11, 25);

test('nextVersion builds YYYY.M.DNN and counts same-day releases', () => {
  assert.equal(nextVersion('2026.8.5-beta.2', xmas), '2026.12.2500');
  assert.equal(nextVersion('2026.12.2500', xmas), '2026.12.2501');
  assert.equal(nextVersion('2026.12.2409', xmas), '2026.12.2500');
  assert.equal(nextVersion('2026.12.2500', new Date(2027, 0, 5)), '2027.1.500');
  assert.equal(nextVersion('2026.8.5', xmas, 'beta'), '2026.12.2500-beta');
  assert.throws(() => nextVersion('2026.12.2599', xmas));
});

test('DNN versions order correctly, including against old YYYY.M.D tags', () => {
  assert.equal(compareVersions('2026.12.2501', '2026.12.2500'), 1);
  assert.equal(compareVersions('2026.12.1000', '2026.12.901'), 1);
  assert.equal(compareVersions('2026.12.2500', '2026.8.5'), 1);
});
