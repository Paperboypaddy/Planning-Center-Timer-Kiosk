'use strict';

// Runs the Apple TV app in a simulator with synthetic data and takes a picture
// of each kiosk screen. Used by GitHub Actions.
//   node tools/check-tvos.js <ServiceTimerTV.app> <picture folder>
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixtureKiosk } = require('./fixture-kiosk');

const [app, out] = process.argv.slice(2);
const bundle = 'com.paperboypaddy.servicetimer.tv';
const simctl = (args, env = {}) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const wait = ms => new Promise(done => setTimeout(done, ms));
const background = require('../design/tokens.json').color.background;

function assertNoCrash() {
  const dir = path.join(os.homedir(), 'Library/Logs/DiagnosticReports');
  const reports = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.startsWith('ServiceTimerTV')) : [];
  if (!reports.length) return;
  for (const name of reports) fs.copyFileSync(path.join(dir, name), path.join(out, name));
  throw new Error('The app crashed. The report is with the pictures.');
}
// The Apple TV home screen has another color in this corner.
function showsKiosk(file) {
  const corner = path.join(os.tmpdir(), 'corner.bmp');
  execFileSync('sips', ['--cropToHeightWidth', '4', '4', '--cropOffset', '8', '8', '-s', 'format', 'bmp', file, '--out', corner], { stdio: 'ignore' });
  const bytes = fs.readFileSync(corner), at = bytes.readUInt32LE(10);
  const wanted = background.match(/[0-9a-f]{2}/gi).map(part => parseInt(part, 16));
  return [bytes[at + 2], bytes[at + 1], bytes[at]].every((value, i) => Math.abs(value - wanted[i]) <= 10);
}

let device;
function saveLog() {
  const log = simctl(['spawn', device, 'log', 'show', '--last', '5m', '--style', 'compact', '--predicate',
    'process == "ServiceTimerTV" OR (process == "SpringBoard" OR process == "PineBoard") AND eventMessage CONTAINS "servicetimer"']);
  fs.writeFileSync(path.join(out, 'app.log'), log);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const devices = Object.entries(JSON.parse(simctl(['list', 'devices', 'available', '--json'])).devices)
    .filter(([runtime]) => runtime.includes('tvOS')).flatMap(([, list]) => list);
  if (!devices.length) throw new Error('No Apple TV simulator is available.');
  const { udid } = devices.at(-1);
  device = udid;
  simctl(['boot', udid]);
  simctl(['bootstatus', udid, '-b']);
  simctl(['install', udid, app]);
  const picture = async name => {
    const file = path.join(out, name + '.png');
    await wait(6000);
    simctl(['io', udid, 'screenshot', file]);
    assertNoCrash();
    if (!showsKiosk(file)) throw new Error(`${name}: the app is not on the screen.`);
  };
  // A start right after the old copy ends can lose to the home screen.
  const launch = async env => {
    try { simctl(['terminate', udid, bundle]); await wait(4000); } catch { /* It was not running. */ }
    simctl(['launch', udid, bundle], Object.fromEntries(Object.entries(env).map(([key, value]) => ['SIMCTL_CHILD_' + key, value])));
  };

  await launch({ SERVICE_TIMER_QA_LOCAL_HOST: '1', SERVICE_TIMER_QA_SYNTHETIC_PCO: '1' });
  await wait(15000);
  await picture('1-setup');

  const kiosk = await startFixtureKiosk({ httpsPort: 18456 });
  const post = async (route, body = {}) => {
    const response = await fetch(kiosk.base + '/api/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await response.json();
    if (!response.ok) throw new Error(`${route}: ${json.error}`);
    return json;
  };
  const get = route => fetch(kiosk.base + '/api/' + route).then(response => response.json());
  try {
    await post('auth/setup', { username: 'Synthetic', password: require('node:crypto').randomUUID() });
    const { code, fingerprint } = await post('displays/enroll', { name: 'Main auditorium' });
    await launch({ SERVICE_TIMER_QA_ADDRESS: 'https://127.0.0.1:18456', SERVICE_TIMER_QA_FINGERPRINT: fingerprint, SERVICE_TIMER_QA_CODE: code });
    await picture('2-signin');
    const { url } = await post('pco/oauth/start');
    await post('pco/oauth/finish', { code: 'synthetic', state: new URL(url).searchParams.get('state') });
    await picture('3-ready');
    const { groups } = await get('pco/plans');
    await post('pco/import', { planIds: [groups[0].serviceTypes[0].plans[0].id] });
    const { services } = await get('state');
    let timer = await get('timer');
    timer = await post('timer', { action: 'load', id: services[0].id, revision: timer.revision });
    timer = await post('timer', { action: 'start', revision: timer.revision, indexAtClick: timer.index });
    timer = await post('timer', { action: 'cue', text: 'Wrap up in two minutes', revision: timer.revision, indexAtClick: timer.index });
    await picture('4-timer');
    await post('timer', { action: 'hold', revision: timer.revision, indexAtClick: timer.index });
    await picture('5-hold');
  } finally { await kiosk.close(); }
}
main().then(() => process.exit(0), error => {
  console.error(error.message);
  try { if (device) saveLog(); } catch (failure) { console.error(`No app log: ${failure.message}`); }
  process.exit(1);
});
