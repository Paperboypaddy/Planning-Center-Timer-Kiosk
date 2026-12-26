'use strict';

const { languageOf } = require('./language');
const spanish = require('./display-es.json');
const { pairLocator } = require('./kiosk-setup');

function translator(language) {
  const es = languageOf(language) === 'es';
  return text => es && Object.prototype.hasOwnProperty.call(spanish, text) ? spanish[text] : text;
}

// What every kiosk shows, decided in one place. The computer server and the TV
// runtime both add this view to their display snapshot. Each platform only
// draws the fields and ticks the countdown between snapshots.
//
// screen  'setup' | 'signin' | 'ready' | 'timer'
// eyebrow, title, message, detail   lines of text, '' when unused
// qr      'large' | 'small' | null, how to draw the snapshot's locator
// overtime  replaces message once a running countdown passes zero
function displayView(s, { localSignIn = false, language } = {}) {
  return renderView(s, localSignIn, translator(language));
}

function renderView(s, localSignIn, t) {
  const connected = s.pcoConnected
    ? [s.organization || 'Planning Center', t('Connected')].join(' · ')
    : '';
  const view = {
    screen: 'ready', eyebrow: 'Service Timer', title: '', message: '', detail: '',
    cue: '', next: '', overtime: '', qr: s.locator ? 'small' : null,
  };

  if (s.active) {
    return {
      ...view, screen: 'timer', eyebrow: s.name || 'Service Timer', title: s.title || '',
      message: s.hold ? t('Emergency hold · Stand by') : s.deadline == null ? t('Paused') : t(s.mode || ''),
      overtime: s.hold || s.deadline == null ? '' : t('Overtime'),
      cue: s.cue || '', next: s.next ? t('Next') + ' · ' + s.next : '', detail: s.offline ? t('No network') : connected,
    };
  }
  // Without a network, phones cannot reach the kiosk and nothing else works yet.
  if (s.network?.offline) return { ...view, ...networkSetup(s, t) };
  if (s.offline && !s.setupRequired) {
    return { ...view, title: t('No network'), qr: null,
      message: t('Connect to Wi-Fi or Ethernet in the system settings. Phones cannot reach this kiosk until then.') };
  }
  if (s.setupRequired) {
    if (!s.locator && !localSignIn) {
      return { ...view, screen: 'setup', title: t('Connect to your network'),
        message: t('Connect this kiosk to Wi-Fi or Ethernet to continue.') };
    }
    return {
      ...view, screen: 'setup', title: t('Set up Service Timer'), qr: s.locator ? 'large' : null,
      message: s.locator
        ? t('Open Service Timer on your phone and scan this code to sign in to Planning Center.')
        : t('Sign in to Planning Center on this computer.'),
      detail: s.locator ? t('Get the app on the App Store or Google Play') : '',
    };
  }
  if (!s.pcoConnected) {
    return {
      ...view, screen: 'signin', title: t('Sign in to Planning Center'), qr: s.locator ? 'large' : null,
      message: s.locator
        ? t('Scan this code in Service Timer on your phone to sign in.')
        : localSignIn ? t('Sign in on this computer.') : t('Open Service Timer on your phone to sign in.'),
    };
  }
  return { ...view, title: t('Ready for service'), message: t('Choose a service on your phone'), detail: connected };
}

// A Linux kiosk gets its network from a phone. `network` is what
// tv-host/linux/network.js says about that. See docs/NETWORK-SETUP.md.
function networkSetup({ network, setupRequired, locator }, t) {
  const view = { screen: 'setup', title: setupRequired ? t('Set up Service Timer') : t('No network') };
  if (network.joining) return { ...view, title: t('Connecting'), message: t('The kiosk is joining the network from your phone.') };
  if (network.looking) return { ...view, message: t('Looking for a network this kiosk knows. The code comes back in a moment.') };
  if (!locator) {
    return { ...view, message: network.waiting ? t('Looking for a network.') : t('Connect an Ethernet cable to this kiosk.') };
  }
  return { ...view, qr: 'large',
    message: network.hotspot
      ? t('Scan the first code with your phone camera to join the kiosk. Then scan the second code in Service Timer.')
      : t('Scan this code in Service Timer on your phone to connect the kiosk to Wi-Fi.'),
    detail: network.failed ? t('That network did not work. Try again.')
      : network.hotspot ? t('Your phone has no internet until the kiosk is connected') : t('Bluetooth must be on') };
}

// The complete state of one screen, for whichever host is drawing it.
// `location` is { addresses, fingerprint }, or null without a network. Reading
// the pairing symbols records that they were shown, so a viewer that must not
// see them passes prompts: false. `network` is only for the kiosk's own screen.
function displaySnapshot({ timer, setup, pairing, location, network = null, offline = false, setupRequired, pcoConnected, organization, localSignIn, language, prompts = true }) {
  let locator = null;
  const code = network?.code || undefined;
  // A following TV only needs a fresh list of interfaces to draw a code.
  if (location && !network?.joining && !network?.looking &&
      (setupRequired || code || pairing.qrTtl() || !timer.active())) {
    const { addresses, fingerprint } = location;
    if (addresses.length || code?.bluetooth) {
      locator = setupRequired ? setup.setupQr(addresses, fingerprint, code)?.locator || null
        : pairLocator(addresses, fingerprint, null, code);
    }
  }
  const prompt = prompts ? pairing.display() : {};
  const t = translator(language);
  const snapshot = { ...timer.displaySnapshot(t('Service starts in'), t('Pre-service starts in')), setupRequired, pcoConnected, network, offline,
    organization: pcoConnected ? organization || null : null, locator,
    symbols: prompt.emojis || null, symbolsTtl: prompt.ttl || 0 };
  return { ...snapshot, view: renderView(snapshot, localSignIn, t) };
}

module.exports = { displaySnapshot, displayView };
