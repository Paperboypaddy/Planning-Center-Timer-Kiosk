'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { displaySnapshot, displayView } = require('../server/display-view');

test('a running screen only queries network addresses while showing a code', () => {
  let reads = 0, ttl = 0;
  const picture = () => displaySnapshot({
    location: { get addresses() { reads++; return ['https://192.0.2.' + reads]; }, fingerprint: 'test' },
    pairing: { qrTtl: () => ttl, display: () => ({ emojis: 'symbols', ttl: 12 }) },
    timer: { active: () => true, displaySnapshot: () => ({ active: true }) },
    setupRequired: false,
  });
  assert.equal(picture().symbols, 'symbols');
  assert.equal(reads, 0);
  ttl = 100;
  assert.equal(new URL(picture().locator).searchParams.get('address'), 'https://192.0.2.1');
  assert.equal(new URL(picture().locator).searchParams.get('address'), 'https://192.0.2.2');
  ttl = 0;
  assert.equal(picture().locator, null);
  assert.equal(reads, 2);
});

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
});

test('a kiosk without a network says so', () => {
  const claimed = { active: false, setupRequired: false, pcoConnected: true, locator: null, offline: true };
  const running = { ...claimed, active: true, title: 'Welcome', deadline: 1, mode: 'On time' };
  // A TV, a Mac, a Windows computer or a desktop.
  assert.deepEqual([displayView(claimed).screen, displayView(claimed).title, displayView(claimed).qr], ['ready', 'No network', null]);
  assert.match(displayView(claimed).message, /system settings/);
  assert.deepEqual([displayView(running).screen, displayView(running).title, displayView(running).detail], ['timer', 'Welcome', 'No network']);

  // A Linux kiosk that a phone can help.
  const locator = 'servicetimer://pair?x', network = { offline: true };
  const bluetooth = { ...claimed, locator, network };
  const hotspot = { ...bluetooth, network: { ...network, hotspot: { ssid: 'x', qr: 'WIFI:x' } } };
  assert.deepEqual([displayView(bluetooth).title, displayView(bluetooth).qr], ['No network', 'large']);
  assert.match(displayView(hotspot).message, /first code.*second code/);
  assert.equal(displayView({ ...hotspot, setupRequired: true }).title, 'Set up Service Timer');
  assert.match(displayView({ ...bluetooth, network: { ...network, failed: true } }).detail, /did not work/);
  assert.deepEqual([displayView({ ...running, locator, network }).qr, displayView({ ...running, locator, network }).detail], ['small', 'No network']);
  assert.equal(displayView({ ...claimed, network: { ...network, joining: true } }).title, 'Connecting');
  assert.match(displayView({ ...claimed, network: { ...network, looking: true } }).message, /Looking/);
  assert.match(displayView({ ...claimed, network: { ...network, waiting: true } }).message, /Looking/);
  assert.match(displayView({ ...claimed, network }).message, /Ethernet cable/);
});
