'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { displayView } = require('../server/display-view');

test('every kiosk moves through setup, sign-in, ready and timer', () => {
  const idle = { active: false, setupRequired: true, pcoConnected: false, locator: 'servicetimer://pair?x' };
  const screens = [
    [{ ...idle }, 'setup', 'large'],
    [{ ...idle, locator: null }, 'setup', null],
    [{ ...idle, setupRequired: false }, 'signin', 'large'],
    [{ ...idle, setupRequired: false, pcoConnected: true, organization: 'Example Church' }, 'ready', 'small'],
    [{ active: true, title: 'Welcome', name: 'Sunday', deadline: 1, mode: 'Full item length', next: 'Talk', locator: null }, 'timer', null],
  ];
  for (const [snapshot, screen, qr] of screens) {
    const view = displayView(snapshot);
    assert.equal(view.screen, screen);
    assert.equal(view.qr, qr);
    assert.ok(view.title);
    assert.ok(view.message);
  }
  assert.equal(displayView(screens[3][0]).detail, 'Example Church · Connected');
  assert.equal(displayView(screens[4][0]).next, 'Next · Talk');
  assert.equal(displayView({ ...screens[4][0], hold: true, deadline: null }).message, 'Emergency hold · Stand by');
  assert.equal(displayView({ ...screens[4][0], deadline: null }).message, 'Paused');
  assert.match(displayView({ ...idle, locator: null }, { localSignIn: true }).message, /on this computer/);
  assert.match(displayView({ ...idle, wifi: { ssid: 'Fixture' } }).message, /Join Fixture/);
});
