'use strict';

const fs = require('fs');
const path = require('path');

const { loadConfig } = require('./config');
const { createApp } = require('./app');

// The Linux kiosk's server. It listens on this computer only. Caddy
// (see kiosk/install.sh) adds HTTPS for phones and other computers. macOS,
// Windows and TV kiosks run tv-host/ inside a native app instead.
const PORT = Number(process.env.KIOSK_PORT || 3001);
const CONFIG_PATH = process.env.KIOSK_CONFIG || path.join(__dirname, '..', 'config.json');

const config = loadConfig(CONFIG_PATH);

const { app, pi } = createApp({
  piOptions: { enabled: process.env.KIOSK_PI_SETUP === '1' },
  config,
  configPath: CONFIG_PATH,
  runScheduler: true,
});

if (process.env.KIOSK_PI_SETUP === '1') {
  setTimeout(() => pi.start().catch(() => console.warn('[setup] Wi-Fi setup unavailable')), 30000).unref();
}

// Loopback only. Caddy adds HTTPS for phones and other computers.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`[kiosk-control] listening on http://127.0.0.1:${PORT} (localhost only)`);
});

console.log(`[kiosk-control] config file: ${CONFIG_PATH}`);
console.log(`[kiosk-control] kiosk screen: http://127.0.0.1:${PORT}/kiosk`);
