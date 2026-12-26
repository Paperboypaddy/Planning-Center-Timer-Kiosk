'use strict';

// Walks the debug Android TV app on an emulator through every kiosk state and
// saves a screenshot of each. Planning Center data and accounts are synthetic,
// and scanned codes are never printed.
//
// node mobile/tool/tv_screens.js <debug apk> <output folder>
// Needs adb with one running Android TV emulator, and zbarimg to read QR codes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');

const [apk, output] = process.argv.slice(2);
const TV = 'com.paperboypaddy.servicetimer.tv';
const HOST_PORT = 18555, KIOSK_PORT = 18443, EXTERNAL_PORT = 18601;
const adb = (...args) => execFileSync('adb', args, { maxBuffer: 1e8 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const press = async (...keys) => { for (const key of keys) { adb('shell', 'input', 'keyevent', key); await sleep(700); } };

async function capture(name, wait = 2500) {
  await sleep(wait);
  const file = path.join(output, name + '.png');
  fs.writeFileSync(file, adb('exec-out', 'screencap', '-p'));
  console.log('captured', name);
  return file;
}

// Reads the code a phone would see. Returns null while none is on screen.
function scan(file) {
  try {
    const text = execFileSync('zbarimg', ['--raw', '--quiet', '-Sdisable', '-Sqrcode.enable', file], { stdio: ['ignore', 'pipe', 'ignore'] });
    const code = new URL(text.toString().trim().split('\n')[0]);
    return code.protocol === 'servicetimer:' ? code : null;
  } catch { return null; }
}

async function until(check, what, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const result = await check();
    if (result) return result;
    await sleep(2000);
  }
  throw new Error('Timed out waiting for ' + what);
}

function client(port) {
  let cookie;
  const call = (route, body) => new Promise((resolve, reject) => {
    const data = body && JSON.stringify(body);
    const request = https.request({ host: '127.0.0.1', port, path: '/api/' + route, method: body ? 'POST' : 'GET',
      rejectUnauthorized: false, // Both ends are synthetic and on this machine.
      headers: { ...(cookie && { Cookie: cookie }), ...(data && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }) },
    }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => {
        cookie = response.headers['set-cookie']?.[0].split(';')[0] || cookie;
        if (response.statusCode >= 400) return reject(new Error(`${route} returned ${response.statusCode}`));
        resolve(JSON.parse(text));
      });
    });
    request.on('error', reject);
    request.end(data);
  });
  call.timer = async (action, extra = {}) => {
    const { revision, index } = await call('timer');
    return call('timer', { action, revision, indexAtClick: index, ...extra });
  };
  call.load = async () => {
    await call('pco/import', { planIds: ['12'] });
    await call.timer('load', { id: (await call('state')).services[0].id });
  };
  return call;
}

async function ownKiosk() {
  // The emulator can briefly drop its adb connection just after boot.
  // Only retry that transport error, leaving APK failures visible.
  await until(() => {
    try {
      adb('install', '-r', apk);
      return true;
    } catch (error) {
      if (error.stderr?.includes('adb: device offline')) return false;
      throw error;
    }
  }, 'the TV emulator to come online for installation', 15);
  adb('logcat', '-c');
  adb('shell', 'am', 'start', '-W', '-n', `${TV}/.MainActivity`, '--ez', 'qaSyntheticPco', 'true');
  const first = await until(async () => scan(await capture('01-setup')), 'the first-run code');
  assert.match(first.searchParams.get('setupToken') || '', /^[\w-]{43}$/);
  // Settings sits beside the longest message here. It hides again after six seconds.
  await press('DPAD_CENTER');
  assert.ok(scan(await capture('01-setup-settings', 500)), 'the setup code scans beside Settings');
  await sleep(6000);
  adb('forward', `tcp:${HOST_PORT}`, `tcp:${new URL(first.searchParams.get('address')).port}`);

  const call = client(HOST_PORT);
  await call('auth/setup', { username: 'screens', password: 'synthetic-password', setupToken: first.searchParams.get('setupToken') });
  const later = await until(async () => {
    const code = scan(await capture('02-signin'));
    return code && !code.searchParams.has('setupToken') && code;
  }, 'the sign-in code', 10);
  assert.equal(later.searchParams.get('id'), first.searchParams.get('id'));

  const { url } = await call('pco/oauth/start', {});
  await call('pco/oauth/finish', { code: 'fixture-code', state: new URL(url).searchParams.get('state') });
  assert.ok(scan(await capture('03-ready')), 'the small ready code scans');

  await call.load();
  await capture('04-timer-paused');
  await call.timer('start');
  await capture('05-timer-running');
  await call.timer('duration', { seconds: 5025 });
  await capture('06-timer-long');
  await call.timer('duration', { seconds: 40 });
  await capture('07-timer-warning');
  await call.timer('cue', { text: 'Two minutes until the message. Keep the band playing and hold the lights where they are until the signal.' });
  await call('pairing/showqr', {});
  await call.timer('duration', { seconds: 1 });
  assert.ok(scan(await capture('08-overtime-cue-code', 5000)), 'the code beside a full timer scans');
  await call.timer('clearCue');
  const nonce = require('node:crypto').randomBytes(32).toString('base64');
  const { id } = await call('pairing/start', { commit: require('node:crypto').createHash('sha256').update(nonce).digest('base64url') });
  await call('pairing/reveal', { id, nonce });
  await capture('09-pairing-symbols');
  await call.timer('hold');
  await capture('10-hold');
}

// The TV as a display for another kiosk. A relay in between can remove the
// shared view, which is what a kiosk from before it would send.
async function externalKiosk() {
  const fixture = name => fs.readFileSync(path.resolve(__dirname, '../test/fixtures', name));
  let legacy = false;
  const relay = https.createServer({ cert: fixture('kiosk1-cert.pem'), key: fixture('kiosk1-key.pem') }, (request, response) => {
    const forward = https.request({ host: '127.0.0.1', port: KIOSK_PORT, path: request.url, method: request.method,
      rejectUnauthorized: false, headers: { ...request.headers, 'x-forwarded-proto': 'https' } }, async answer => {
      const chunks = [];
      for await (const chunk of answer) chunks.push(chunk);
      let body = Buffer.concat(chunks);
      if (legacy && request.url === '/api/tv-display/snapshot') {
        const { view, ...rest } = JSON.parse(body);
        body = Buffer.from(JSON.stringify(rest));
      }
      const { 'content-length': _, 'transfer-encoding': __, etag, ...headers } = answer.headers;
      response.writeHead(answer.statusCode, { ...headers, 'Content-Length': body.length });
      response.end(body);
    });
    forward.on('error', () => response.destroy());
    request.pipe(forward);
  }).listen(EXTERNAL_PORT, '127.0.0.1');
  await once(relay, 'listening');
  const kiosk = spawn(process.execPath, [path.join(__dirname, 'simulator_kiosk.js')], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(kiosk.stdout, 'data');
    const call = client(EXTERNAL_PORT);
    await call('auth/login', { username: 'simulator-admin', password: 'synthetic-password' });

    // One press shows Settings, the next opens it. Return has the focus.
    await press('DPAD_CENTER');
    await capture('11-settings-button', 500);
    await press('DPAD_CENTER');
    await capture('12-settings', 1000);
    await press('DPAD_LEFT', 'DPAD_CENTER');
    await capture('13-external-form', 1500);
    adb('reverse', `tcp:${EXTERNAL_PORT}`, `tcp:${EXTERNAL_PORT}`);
    const { code, fingerprint } = await call('displays/enroll', { name: 'Side room' });
    for (const text of [`https://127.0.0.1:${EXTERNAL_PORT}`, fingerprint, code]) {
      adb('shell', 'input', 'text', text);
      await press('TAB');
    }
    await capture('14-external-form-filled', 1000);
    await press('DPAD_RIGHT', 'DPAD_CENTER');
    await until(async () => (await call('displays')).displays.some(display => display.connected), 'the TV to connect', 10);
    await capture('15-external-connected');
    await call.load();
    await call.timer('start');
    await capture('16-external-timer');
    legacy = true;
    await capture('17-external-legacy-timer');
    await call.timer('hold');
    await capture('18-external-legacy-hold');
    kiosk.kill();
    await capture('19-external-lost', 13000);
  } finally {
    kiosk.kill();
    relay.closeAllConnections();
    relay.close();
  }
}

(async () => {
  if (!output) throw new Error('Usage: tv_screens.js <debug apk> <output folder>');
  fs.mkdirSync(output, { recursive: true });
  await ownKiosk();
  await externalKiosk();
  console.log('All screens captured');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
