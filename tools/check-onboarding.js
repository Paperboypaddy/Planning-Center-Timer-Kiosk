'use strict';

// Optional Playwright acceptance check. No device discovery, CDP, account or
// external request is needed. The Wi-Fi adapter only accepts fixture commands.
const { chromium } = require('playwright');
const { once, EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-qr-'));
  const configPath = path.join(dir, 'config.json');
  process.env.KIOSK_CERT = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  delete process.env.KIOSK_PCO_API_KEY;
  const kiosk = Object.assign(new EventEmitter(), { navigate: async () => {} });
  const { app, pi } = createApp({ config: loadConfig(configPath), configPath, kiosk,
    piOptions: { enabled: true }, cec: { isAvailable: () => false },
    wifi: { isAvailable: () => true, nmcli: async () => ({ ok: true, out: 'wifi:disconnected:' }) } });
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const hotspot of [false, true]) {
      if (hotspot) await pi.start();
      for (const [width, height] of [[1280, 720], [1024, 768], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        await page.goto(base + '/nowplaying');
        await page.waitForFunction(count => {
          const visible = [...document.images].filter(img => img.offsetWidth && img.naturalWidth);
          return visible.length === count && document.querySelector('#sub').textContent;
        }, hotspot ? 2 : 1, { timeout: 5000 });
        const boxes = await page.evaluate(() => [document.querySelector('main'),
          ...[...document.images].filter(img => img.offsetWidth).map(img => img.parentNode)]
          .map(el => el.getBoundingClientRect().toJSON()));
        for (const [i, box] of boxes.entries()) {
          assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height);
          for (const other of boxes.slice(i + 1)) {
            assert.ok(box.right <= other.left || other.right <= box.left ||
              box.bottom <= other.top || other.bottom <= box.top, JSON.stringify(boxes));
          }
        }
        console.log(width + 'x' + height, hotspot ? 'Pi hotspot' : 'computer', 'QR layout passed');
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
