'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findBrowser, buildCommandLine, isWayland } = require('../kiosk/launch-kiosk');

const base = { chrome: 'chrome', profileDir: '/p', url: 'http://127.0.0.1:3001/kiosk' };

test('the kiosk opens fullscreen without a remote debugging port', () => {
  const line = buildCommandLine({ ...base, kiosk: true });
  assert.equal(line[0], 'chrome');
  assert.ok(line.includes('--user-data-dir=/p'));
  assert.ok(line.includes('--blink-settings=backgroundcolor=FF000000'));
  assert.deepEqual(line.slice(-2), ['--kiosk', base.url]);
  assert.ok(!line.some(flag => /remote-debugging|ozone/.test(flag)));
});

test('window mode opens the same page in a normal window', () => {
  const line = buildCommandLine(base);
  assert.equal(line.at(-1), base.url);
  assert.ok(!line.includes('--kiosk'));
});

test('Wayland sessions select the matching Chromium backend', () => {
  assert.ok(buildCommandLine({ ...base, wayland: true }).includes('--ozone-platform=wayland'));
  assert.equal(isWayland({}), false);
  assert.equal(isWayland({ WAYLAND_DISPLAY: 'wayland-0' }), true);
  assert.equal(isWayland({ XDG_SESSION_TYPE: 'wayland' }), true);
  assert.equal(isWayland({ XDG_SESSION_TYPE: 'x11' }), false);
});

test('an explicit browser must exist', () => {
  assert.equal(findBrowser({ KIOSK_CHROMIUM: process.execPath }), process.execPath);
  assert.throws(() => findBrowser({ KIOSK_CHROMIUM: '/missing/browser' }), /not found/);
});
