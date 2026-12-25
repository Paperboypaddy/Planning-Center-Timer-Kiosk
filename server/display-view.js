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
      cue: s.cue || '', next: s.next ? 'Next · ' + s.next : '', detail: s.offline ? 'No network' : connected,
    };
  }
  // Without a network, phones cannot reach the kiosk and nothing else works yet.
  if (s.network?.offline) return { ...view, ...networkSetup(s) };
  if (s.offline && !s.setupRequired) {
    return { ...view, title: 'No network', qr: null,
      message: 'Connect to Wi-Fi or Ethernet in the system settings. Phones cannot reach this kiosk until then.' };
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

// A Linux kiosk gets its network from a phone. `network` is what
// tv-host/linux/network.js says about that. See docs/NETWORK-SETUP.md.
function networkSetup({ network, setupRequired, locator }) {
  const view = { screen: 'setup', title: setupRequired ? 'Set up Service Timer' : 'No network' };
  if (network.joining) return { ...view, title: 'Connecting', message: 'The kiosk is joining the network from your phone.' };
  if (network.looking) return { ...view, message: 'Looking for a network this kiosk knows. The code comes back in a moment.' };
  if (!locator) {
    return { ...view, message: network.waiting ? 'Looking for a network.' : 'Connect an Ethernet cable to this kiosk.' };
  }
  return { ...view, qr: 'large',
    message: network.hotspot
      ? 'Scan the first code with your phone camera to join the kiosk. Then scan the second code in Service Timer.'
      : 'Scan this code in Service Timer on your phone to connect the kiosk to Wi-Fi.',
    detail: network.failed ? 'That network did not work. Try again.'
      : network.hotspot ? 'Your phone has no internet until the kiosk is connected' : 'Bluetooth must be on' };
}

// The complete state of one screen, for whichever host is drawing it.
// `location` is { addresses, fingerprint }, or null without a network. Reading
// the pairing symbols records that they were shown, so a viewer that must not
// see them passes prompts: false. `network` is only for the kiosk's own screen.
function displaySnapshot({ timer, setup, pairing, location, network = null, offline = false, setupRequired, pcoConnected, organization, localSignIn, prompts = true }) {
  let locator = null;
  const code = network?.code || undefined;
  if (location && (location.addresses.length || code?.bluetooth) && !network?.joining && !network?.looking) {
    const { addresses, fingerprint } = location;
    if (setupRequired) locator = setup.setupQr(addresses, fingerprint, code)?.locator || null;
    else if (code || pairing.qrTtl() || !timer.active()) locator = pairLocator(addresses, fingerprint, null, code);
  }
  const prompt = prompts ? pairing.display() : {};
  const snapshot = { ...timer.displaySnapshot(), setupRequired, pcoConnected, network, offline,
    organization: pcoConnected ? organization || null : null, locator,
    symbols: prompt.emojis || null, symbolsTtl: prompt.ttl || 0 };
  return { ...snapshot, view: displayView(snapshot, { localSignIn }) };
}

module.exports = { displaySnapshot, displayView };
