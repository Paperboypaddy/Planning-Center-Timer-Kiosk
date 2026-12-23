'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');

const { loadConfig } = require('./config');
const { KioskDriver } = require('./kiosk');
const { createApp } = require('./app');

// By default the control server binds to localhost only; on Linux/macOS Caddy
// (see kiosk/install.sh) exposes the panel over HTTPS on the LAN.
//
// In the Windows single-file app (KIOSK_TLS=1) there is no Caddy, so we serve
// the panel ourselves: an HTTPS listener on 0.0.0.0:443 (the LAN panel) plus a
// plain-HTTP listener on 127.0.0.1:3001 (the kiosk window and local control).
// Authentication (a cookie-based login page with a first-run admin setup) is
// handled inside the app on every platform; Caddy is only a TLS proxy.
const PORT = Number(process.env.KIOSK_PORT || 3001);
const PANEL_PORT = Number(process.env.KIOSK_PANEL_PORT || 443);
const NATIVE_ONLY = process.env.KIOSK_NATIVE_DISPLAYS_ONLY === '1';
const TLS = process.env.KIOSK_TLS === '1';
const CERT_FILE = process.env.KIOSK_CERT || '';
const KEY_FILE = process.env.KIOSK_KEY || '';
const CONFIG_PATH = process.env.KIOSK_CONFIG || path.join(__dirname, '..', 'config.json');
const CDP_HOST = process.env.KIOSK_CDP_HOST || '127.0.0.1';
const CDP_PORT = Number(process.env.KIOSK_CDP_PORT || 9222);

const config = loadConfig(CONFIG_PATH);
const kiosk = new KioskDriver({
  host: CDP_HOST,
  port: CDP_PORT,
  idleUrl: `http://127.0.0.1:${PORT}/nowplaying`,
});

const { app, pi } = createApp({
  piOptions: { enabled: process.env.KIOSK_PI_SETUP === '1' },
  config,
  kiosk,
  configPath: CONFIG_PATH,
  setupOptions: process.versions.electron ? { safeStorage: require('electron').safeStorage } : {},
  idleUrl: `http://127.0.0.1:${PORT}/nowplaying`,
  runScheduler: true,
  nativeOnly: NATIVE_ONLY,
});

if (!NATIVE_ONLY) kiosk.start();
if (process.env.KIOSK_PI_SETUP === '1') {
  setTimeout(() => pi.start().catch(() => console.warn('[setup] Wi-Fi setup unavailable')), 30000).unref();
}

if (TLS) {
  if (!CERT_FILE || !KEY_FILE) {
    console.error('[kiosk-control] KIOSK_TLS=1 requires KIOSK_CERT and KIOSK_KEY');
    process.exit(1);
  }
  https
    .createServer({ key: fs.readFileSync(KEY_FILE), cert: fs.readFileSync(CERT_FILE) }, app)
    .listen(PANEL_PORT, '0.0.0.0', () => {
      console.log(`[kiosk-control] panel https://0.0.0.0:${PANEL_PORT} (login page; loopback exempt)`);
    });
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`[kiosk-control] local http://127.0.0.1:${PORT} (kiosk window, no auth)`);
  });
} else {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`[kiosk-control] listening on http://127.0.0.1:${PORT} (localhost only)`);
  });
}

console.log(`[kiosk-control] config file: ${CONFIG_PATH}`);
console.log(NATIVE_ONLY ? "[kiosk-control] Native TV display mode" : `[kiosk-control] CDP endpoint: ${CDP_HOST}:${CDP_PORT}`);
console.log(`[kiosk-control] kiosk idle page: http://127.0.0.1:${PORT}/nowplaying`);
