'use strict';

// Opens the kiosk screen in Chromium on Linux. X-only extras (waiting for the
// X server, disabling blanking, hiding the cursor) are skipped under Wayland,
// for example NixOS with Cage. Windows and macOS have their own apps.
//
//   --kiosk   fullscreen (default: a normal window)
//
// Environment:
//   KIOSK_CHROMIUM    explicit browser path (default: found on PATH)
//   KIOSK_PROFILE_DIR persistent profile folder
//   KIOSK_URL         page to show (default: the kiosk screen)
//   KIOSK_X_TIMEOUT   seconds to wait for X (default 60)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DEFAULT_URL = 'http://127.0.0.1:3001/kiosk';
const BROWSERS = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

function findBrowser(env = process.env) {
  const override = env.KIOSK_CHROMIUM;
  if (override) {
    if (!fs.existsSync(override)) throw new Error(`KIOSK_CHROMIUM set but not found: ${override}`);
    return override;
  }
  const found = BROWSERS.find(name => spawnSync('which', [name], { stdio: 'ignore', env }).status === 0);
  if (!found) throw new Error('no Chromium or Chrome browser found; set KIOSK_CHROMIUM to one');
  return found;
}

function isWayland(env = process.env) {
  return !!(env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland');
}

function buildCommandLine({ chrome, profileDir, url, kiosk = false, wayland = false }) {
  return [chrome,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--noerrdialogs',
    '--disable-session-crashed-bubble',
    '--password-store=basic',
    '--force-dark-mode',
    '--blink-settings=backgroundcolor=FF000000',
    '--disable-features=TranslateUI,MediaRouter',
    ...(wayland ? ['--ozone-platform=wayland'] : []),
    ...(kiosk ? ['--kiosk'] : []),
    url];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The systemd service can start before lightdm has brought up :0.
async function waitForX(timeoutMs) {
  const display = process.env.DISPLAY || ':0';
  const socket = path.join('/tmp/.X11-unix', `X${String(display).replace(/^:/, '')}`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (fs.existsSync(socket)) return;
    if (Date.now() >= deadline) {
      console.error(`error: X server not ready (${socket} missing after ${timeoutMs / 1000}s)`);
      process.exit(1);
    }
    await sleep(1000);
  }
}

function setBlankOff() {
  for (const args of [['s', 'off'], ['s', 'noblank'], ['-dpms']]) {
    try {
      spawnSync('xset', args, { stdio: 'ignore' });
    } catch {
      /* xset missing */
    }
  }
}

function hideCursor() {
  try {
    const child = spawn('unclutter', ['-idle', '0.5', '-root'], { stdio: 'ignore' });
    child.on('error', () => {});
    return child;
  } catch {
    return null;
  }
}

async function main() {
  let chrome;
  try {
    chrome = findBrowser();
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }

  const profileDir = process.env.KIOSK_PROFILE_DIR || path.join(os.homedir(), '.config', 'kiosk-chromium');
  const url = process.env.KIOSK_URL || DEFAULT_URL;
  const wayland = isWayland();
  fs.mkdirSync(profileDir, { recursive: true });

  if (!wayland) {
    await waitForX(Number(process.env.KIOSK_X_TIMEOUT || 60) * 1000);
    setBlankOff();
  }

  const cmdLine = buildCommandLine({ chrome, profileDir, url, kiosk: process.argv.includes('--kiosk'), wayland });
  const browser = spawn(cmdLine[0], cmdLine.slice(1), { stdio: 'inherit' });
  const unclutter = wayland ? null : hideCursor();

  browser.on('error', (err) => {
    console.error(`error: failed to start browser (${cmdLine[0]}): ${err.message}`);
    process.exit(1);
  });
  browser.on('exit', (code, signal) => {
    if (unclutter) {
      try {
        unclutter.kill();
      } catch {
        /* already gone */
      }
    }
    if (signal) process.exit(0);
    process.exit(code == null ? 0 : code);
  });
}

module.exports = { findBrowser, buildCommandLine, isWayland };

if (require.main === module) main();
