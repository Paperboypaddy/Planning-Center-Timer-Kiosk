'use strict';

// Optional Playwright acceptance check for the settings window. Synthetic data
// only.  node tools/check-panel.js [screenshot folder]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startFixtureKiosk } = require('./fixture-kiosk');

const shots = process.argv[2];

async function run() {
  const kiosk = await startFixtureKiosk();
  const browser = await chromium.launch({ headless: true, executablePath: process.env.KIOSK_CHROMIUM });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 860 }, colorScheme: 'dark' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === kiosk.base) return route.continue();
      if (url.pathname !== '/oauth/authorize') return route.abort();
      return route.fulfill({ contentType: 'text/html', body:
        `<script>location.replace(${JSON.stringify(`${kiosk.base}/api/pco/oauth/callback?code=synthetic&state=${url.searchParams.get('state')}`)})</script>` });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const shot = async name => {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive: true });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, name + '.png') });
    };
    await page.goto(kiosk.base + '/');
    await page.fill('[name=username]', 'owner');
    await page.fill('[name=password]', 'synthetic-password');
    await page.fill('[name=confirm]', 'synthetic-password');
    await page.click('text=Continue');
    await page.click('text=Sign in with Planning Center');
    await page.waitForSelector('text=Disconnect', { timeout: 15000 });
    assert.match(await page.textContent('#content'), /Example Church/);
    await shot('panel-planning-center');

    await page.click('#nav >> text=Services');
    await page.click('text=Browse plans');
    await page.locator('#content input[type=checkbox]:enabled').first().check();
    await shot('panel-services');
    await page.click('text=Add selected');
    await page.waitForSelector('text=1 service added');

    await page.click('#nav >> text=Timer');
    await page.click('#content >> text="Load"');
    await page.click('text="Start"');
    await page.waitForFunction(() => /^02:5\d$/.test(document.querySelector('output').textContent));
    await page.fill('[aria-label="Stage cue"]', 'Band to the stage');
    await page.click('text="Send"');
    await page.waitForSelector('.cue:text("Band to the stage")');
    await page.click('text="Next"');
    await page.waitForSelector('.now h2:text("Worship")');
    await page.click('text="Emergency hold"');
    await page.click('text="Release hold"');
    await page.click('dialog button >> text=Release');
    await page.waitForSelector('text="Emergency hold"');
    await page.click('text="+1 min"');
    await page.click('text="Undo"');
    await shot('panel-timer');

    await page.click('#nav >> text=Accounts');
    await page.click('text=Add…');
    await page.fill('dialog [name=username]', 'volunteer');
    await page.fill('dialog [name=password]', 'synthetic-password');
    await shot('panel-dialog');
    await page.click('dialog button >> text=Save');
    await page.waitForSelector('.card:has-text("volunteer")');

    for (const [name, link] of [['displays', 'Phones and displays'], ['device', 'This device'], ['updates', 'Updates']]) {
      await page.click('#nav >> text=' + link);
      await page.waitForTimeout(400);
      if (name === 'displays') {
        await page.click('.card:has-text("Add a TV display") button');
        await page.fill('dialog [name=name]', 'Main auditorium');
        await page.click('dialog button >> text=Create code');
        await page.waitForSelector('pre:has-text("Setup code")');
      }
      await shot('panel-' + name);
      assert.equal(await page.locator('#info.error:visible').count(), 0, link + ': ' + await page.textContent('#info'));
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.click('#nav >> text=Timer');
    await shot('panel-timer-light');
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling on a phone');
    await shot('panel-phone');
    assert.deepEqual(errors, []);
    console.log('Settings window passed');
  } finally { await browser.close(); await kiosk.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
