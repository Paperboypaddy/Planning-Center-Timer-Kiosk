'use strict';

const { pairLocator } = require('./kiosk-setup');

// What every kiosk shows, decided in one place. The computer server and the TV
// runtime both add this view to their display snapshot. Each platform only
// draws the fields and ticks the countdown between snapshots.
//
// screen  'setup' | 'signin' | 'ready' | 'timer'
// eyebrow, title, message, detail   lines of text, '' when unused
// qr      'large' | 'small' | null, how to draw the snapshot's locator
// overtime  replaces message once a running countdown passes zero
function displayView(s, { localSignIn = false } = {}) {
  const connected = s.pcoConnected
    ? [s.organization || 'Planning Center', 'Connected'].join(' · ')
    : '';
  const view = {
    screen: 'ready', eyebrow: 'Service Timer', title: '', message: '', detail: '',
    cue: '', next: '', overtime: '', qr: s.locator ? 'small' : null,
  };

  if (s.active) {
    return {
      ...view, screen: 'timer', eyebrow: s.name || 'Service Timer', title: s.title || '',
      message: s.hold ? 'Emergency hold · Stand by' : s.deadline == null ? 'Paused' : s.mode || '',
      overtime: s.hold || s.deadline == null ? '' : 'Overtime',
      cue: s.cue || '', next: s.next ? 'Next · ' + s.next : '', detail: connected,
    };
  }
  if (s.wifi) {
    return {
      ...view, screen: 'setup', title: 'Connect the kiosk to Wi-Fi', qr: s.locator ? 'large' : null,
      message: s.wifi.switching
        ? 'Connecting. Rejoin your Wi-Fi on your phone.'
        : 'Join ' + s.wifi.ssid + ' with your phone camera, then scan the kiosk code in Service Timer.',
    };
  }
  if (s.setupRequired) {
    if (!s.locator && !localSignIn) {
      return { ...view, screen: 'setup', title: 'Connect to your network',
        message: 'Connect this kiosk to Wi-Fi or Ethernet to continue.' };
    }
    return {
      ...view, screen: 'setup', title: 'Set up Service Timer', qr: s.locator ? 'large' : null,
      message: s.locator
        ? 'Open Service Timer on your phone and scan this code to sign in to Planning Center.'
        : 'Sign in to Planning Center on this computer.',
      detail: s.locator ? 'Get the app on the App Store or Google Play' : '',
    };
  }
  if (!s.pcoConnected) {
    return {
      ...view, screen: 'signin', title: 'Sign in to Planning Center', qr: s.locator ? 'large' : null,
      message: s.locator
        ? 'Scan this code in Service Timer on your phone to sign in.'
        : localSignIn ? 'Sign in on this computer.' : 'Open Service Timer on your phone to sign in.',
    };
  }
  return { ...view, title: 'Ready for service', message: 'Choose a service on your phone', detail: connected };
}

// The complete state of one screen, for whichever host is drawing it.
// `location` is { addresses, fingerprint }, or null without a network. Reading
// the pairing symbols records that they were shown, so a viewer that must not
// see them passes prompts: false.
function displaySnapshot({ timer, setup, pairing, location, wifi = null, setupRequired, pcoConnected, organization, localSignIn, prompts = true }) {
  let locator = null;
  if (location?.addresses.length && !wifi?.switching) {
    if (setupRequired) locator = setup.setupQr(location.addresses, location.fingerprint)?.locator || null;
    else if (pairing.qrTtl() || !timer.active()) locator = pairLocator(location.addresses, location.fingerprint);
  }
  const prompt = prompts ? pairing.display() : {};
  const snapshot = { ...timer.displaySnapshot(), setupRequired, pcoConnected, wifi,
    organization: pcoConnected ? organization || null : null, locator,
    symbols: prompt.emojis || null, symbolsTtl: prompt.ttl || 0 };
  return { ...snapshot, view: displayView(snapshot, { localSignIn }) };
}

module.exports = { displaySnapshot, displayView };
