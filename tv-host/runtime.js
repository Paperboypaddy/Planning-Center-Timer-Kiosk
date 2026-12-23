'use strict';

const { createHost } = require('./host');
const bridge = require('./native-bridge');

const read = name => bridge.call('read', { name });
const save = (name, value) => bridge.call('save', { name, value });
function formRequest(path, values) {
  return bridge.fetchJson('POST', `https://api.planningcenteronline.com/oauth/${path}`, {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Accept': 'application/json',
    'User-Agent': 'planningcenter-timer-kiosk (https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk)',
  }, Object.entries(values).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&'));
}

function start() {
  const host = createHost({ configPath: 'host',
    store: { load: () => read('host.config'), save: config => save('host.config', config) },
    credentials: { load: async () => read('host.oauth'), save: async value => save('host.oauth', value), clear: async () => bridge.call('remove', { name: 'host.oauth' }) },
    tokens: { exchange: values => formRequest('token', values), refresh: values => formRequest('token', values), revoke: values => formRequest('revoke', values) },
    randomToken: () => bridge.call('randomToken', {}),
    challenge: text => bridge.call('challenge', { text }),
    equal: (a, b) => bridge.call('equal', { a, b }),
    fingerprint: bridge.call('fingerprint', {}),
    symbols: nonce => bridge.call('symbols', { nonce }),
  });
  // Both mobile platform adapters call these from their dedicated host queue.
  globalThis.serviceTimerDispatch = async raw => JSON.stringify(await host.dispatch(JSON.parse(raw)));
  globalThis.serviceTimerDisplay = raw => JSON.stringify(host.display(JSON.parse(raw)));
  globalThis.serviceTimerRefresh = async () => { await host.refresh(); return true; };
}

start();
