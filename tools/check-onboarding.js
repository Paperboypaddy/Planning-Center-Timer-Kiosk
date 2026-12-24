'use strict';

// Optional Playwright acceptance check for the computer kiosk: layouts, sign-in
// on the computer itself, choosing a plan and the running timer. Everything is
// synthetic and no external request is made.
//   node tools/check-onboarding.js [screenshot folder]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startFixtureKiosk } = require('./fixture-kiosk');

const sizes = [[1280, 720], [1024, 768], [1920, 1080]];
const shots = process.argv[2];

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.KIOSK_CHROMIUM });
  const errors = [];
  async function open(kiosk) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    // Stand in for Planning Center: approve at once and return to the kiosk.
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === kiosk.base) return route.continue();
      if (url.pathname !== '/oauth/authorize') return route.abort();
      const back = `${kiosk.base}/api/pco/oauth/callback?code=synthetic&state=${url.searchParams.get('state')}`;
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(back)})</script>` });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return page;
  }
  const shot = async (page, name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, name + '.png') });
  };
  // Nothing on the screen may leave it or cover something else.
  async function layout(page, name) {
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(150);
      const boxes = await page.evaluate(() => [...document.querySelectorAll('#eyebrow,#title,#clock,figure,#message,#local,#cue,#next,#symbols,#small-code,#detail')]
        .filter(node => node.offsetWidth && (node.textContent || node.src || node.querySelector('img')))
        .map(node => ({ id: node.id, ...node.getBoundingClientRect().toJSON() })));
      for (const [i, box] of boxes.entries()) {
        assert.ok(box.left >= -1 && box.right <= width + 1 && box.top >= -1 && box.bottom <= height + 1, `${name} ${width}: ${JSON.stringify(box)}`);
        for (const other of boxes.slice(i + 1)) {
          assert.ok(box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1,
            `${name} ${width}: ${box.id} overlaps ${other.id}`);
        }
      }
      console.log(`${name} ${width}x${height} passed`);
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
    await shot(page, name);
  }

  const hotspot = await startFixtureKiosk({ hotspot: true });
  const kiosk = await startFixtureKiosk();
  try {
    const wifi = await open(hotspot);
    await wifi.goto(hotspot.base + '/kiosk');
    await wifi.waitForSelector('#wifi-code img[src]');
    await layout(wifi, 'hotspot');

    const page = await open(kiosk);
    await page.goto(kiosk.base + '/kiosk');
    await page.waitForSelector('#large-code img[src]');
    await layout(page, 'setup');
    await page.click('#local');
    await shot(page, 'administrator');
    await page.fill('[name=username]', 'owner');
    await page.fill('[name=password]', 'synthetic-password');
    await page.fill('[name=confirm]', 'synthetic-password');
    await page.click('dialog .primary');
    await page.waitForSelector('text=Connect Planning Center');
    await shot(page, 'planning-center');
    await page.waitForFunction(() => document.querySelector('#screen').dataset.screen === 'signin');
    await page.click('dialog .primary');
    await page.waitForSelector('dialog .list button', { timeout: 15000 });
    await shot(page, 'choose-service');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#screen').dataset.screen === 'ready');
    await layout(page, 'ready');

    await page.mouse.move(500, 500);
    await page.click('#settings');
    await page.click('dialog >> text=Choose service');
    await page.click('dialog .list button >> nth=0');
    await page.waitForFunction(() => document.querySelector('#screen').dataset.screen === 'timer');
    await page.mouse.move(520, 500);
    await page.click('#settings');
    await page.click('dialog >> text=Start');
    await page.waitForFunction(() => /^02:5\d$/.test(document.querySelector('#clock').textContent));
    await page.evaluate(async () => {
      const { api } = window.ServiceTimer;
      const { revision, index } = await api('timer');
      await api('timer', { action: 'cue', text: 'Band to the stage', revision, indexAtClick: index });
    });
    // Phones pair without a browser, so this comes from outside the page.
    await fetch(kiosk.base + '/api/pairing/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await page.waitForSelector('#symbols:not([hidden])');
    await layout(page, 'timer');
    await page.evaluate(async () => {
      const { api } = window.ServiceTimer;
      const { revision, index } = await api('timer');
      await api('timer', { action: 'adjust', seconds: -400, revision, indexAtClick: index });
    });
    await page.waitForFunction(() => document.querySelector('#screen').dataset.tone === 'danger');
    await shot(page, 'overtime');
    assert.deepEqual(errors, []);
    console.log('Local sign-in, service choice and timer passed');
  } finally {
    await browser.close();
    await hotspot.close();
    await kiosk.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
