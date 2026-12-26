'use strict';

// How a phone gives a kiosk its network: over Bluetooth, or else on a hotspot
// that the kiosk opens. docs/NETWORK-SETUP.md is the contract with the app.
const { randomBytes } = require('node:crypto');
const { validNetwork } = require('./wifi');

const SECOND = 1000, MINUTE = 60 * SECOND;
const AT_START = 30 * SECOND, LATER = MINUTE; // Without a network for this long.
const HOTSPOT_LOST = 30 * SECOND;
const LOOK = 4 * MINUTE; // How often the kiosk goes back to the networks it knows,
const PHONE = 15 * MINUTE; // or after this long if a phone is on the hotspot.
const NEW_CODE = 3 * MINUTE, CODE = 10 * MINUTE;
const RESULT = 5 * MINUTE; // A code still reads the result after setup ended.
const NEARBY = 15 * MINUTE;

const READ = 'GET /api/network', JOIN = 'POST /api/network/join';
const number = address => String(address).split('.').reduce((all, part) => all * 256 + Number(part), 0);
const sameNetwork = (a, b, prefix) => {
  const size = 2 ** (32 - prefix);
  return Math.floor(number(a) / size) === Math.floor(number(b) / size);
};

// `setup` is auto, bluetooth, hotspot or off, and null on a desktop, which has
// its own network settings.
function createNetwork({ call, run, wifi, setup, headless, claimed }) {
  // Not the time of day: that jumps when a kiosk without a battery gets a network.
  const now = () => call('uptime', {});
  const started = now();
  const own = headless
    ? { ssid: 'Service Timer ' + call('fingerprintHex', {}).slice(0, 4).toUpperCase(), password: '' }
    : { ssid: 'ServiceTimer-' + randomBytes(4).toString('hex'), password: randomBytes(12).toString('hex') };
  let online = null, since = started, patience = AT_START;
  let mode = null, offered = false, ended = -Infinity, next = 0;
  let hotspot = null; // { device, opened, missingSince } while it is up
  let leftover = null; // Device still running a hotspot we tried to close.
  let joining = false, looking = false, error = null;
  let networks = [], listed = -Infinity, wifiSeen = -Infinity, phoneHeard = -Infinity;
  const codes = [];

  // One change at a time. A join waits for whatever the kiosk is doing.
  let last = Promise.resolve(), busy = 0;
  function alone(work) {
    busy += 1;
    const result = last.then(work);
    last = result.catch(() => {}).then(() => { busy -= 1; });
    return result;
  }

  const outside = () => call('addresses', {}).filter(({ device }) => device !== hotspot?.device && device !== leftover);
  const addresses = () => outside().map(({ url }) => url);
  async function check() {
    // The first check may come from settings before the background watch.
    if (setup && (online === null || leftover)) leftover = await stopHotspot();
    let up = outside().length > 0;
    // Even with Ethernet up, NetworkManager can gain or lose an adapter.
    if (!up || now() - wifiSeen >= MINUTE) {
      wifiSeen = now();
      const previous = wifi.device();
      up = await wifi.look() || up;
      if (previous !== wifi.device()) {
        networks = [];
        listed = -Infinity;
      }
    }
    if (online && !up) { since = now(); patience = LATER; }
    online = up;
  }
  async function list() {
    const found = await wifi.networks();
    if (!found.ok) return found;
    listed = now();
    // The strongest access point of each network.
    const best = new Map();
    for (const network of found.networks) if (!(best.get(network.ssid)?.signal >= network.signal)) best.set(network.ssid, network);
    networks = [...best.values()].sort((a, b) => b.signal - a.signal).slice(0, 50);
    return found;
  }

  // Settings and phones can ask at the same time. Queue just one scan with
  // the other radio operations, so a join never waits for a scan per reader.
  let scan = null;
  function readNetworks() {
    if (!scan) {
      // The hotspot may have opened while we waited for the radio.
      scan = alone(() => hotspot ? { ok: true, networks } : list())
        .finally(() => { scan = null; });
    }
    return scan;
  }

  function end() {
    if (offered) ended = now();
    offered = false;
  }
  async function offer({ resumeHotspot = false } = {}) {
    next = now() + MINUTE; // Try again if neither works.
    // A phone already using the hotspot will be looking for that same Wi-Fi.
    const tryBluetooth = setup !== 'hotspot' && !(resumeHotspot && wifi.supported());
    if (tryBluetooth && (await run('bluetooth-start')).ok) {
      mode = 'bluetooth';
      offered = true;
      next = now() + LOOK;
      if (wifi.supported()) await list();
    } else if (setup !== 'bluetooth' && !online && wifi.supported()) {
      // The radio cannot look for networks once the hotspot is up.
      await list();
      const device = wifi.device();
      hotspot = { device, opened: now(), missingSince: null };
      if ((await run('hotspot-add', { device, ...own })).ok && (await run('hotspot-start')).ok) {
        mode = 'hotspot';
        offered = true;
        next = now() + LOOK;
      } else await close();
    }
  }
  async function stopHotspot() {
    if ((await run('hotspot-stop')).ok) return null;
    return wifi.hotspotDevice();
  }
  async function close() {
    const device = await stopHotspot();
    if (device && offered && !online) return false; // Keep the phone connected for a retry.
    leftover = device;
    hotspot = mode = null;
    end();
    return !device;
  }
  async function stop() {
    error = null;
    next = 0;
    if (hotspot) return close();
    end();
    // The phone that did this may go on over Bluetooth.
    if (mode && !call('bluetooth', {}).phone) {
      await run('bluetooth-stop');
      mode = null;
    }
  }

  // A router may start slower than the kiosk, or come back hours later.
  async function lookForKnown() {
    next = now() + LOOK;
    if (!wifi.supported() || !await wifi.knowsNetworks()) return;
    if (mode === 'bluetooth') {
      if (!call('bluetooth', {}).phone) await run('wifi-resume', { device: wifi.device() });
      return;
    }
    if (now() - hotspot.opened < PHONE && await phoneOnHotspot()) {
      next = now() + 30 * SECOND;
      return;
    }
    looking = true;
    try {
      if (!await close()) return;
      await run('wifi-resume', { device: wifi.device() });
      for (let i = 0; i < 6 && !online; i += 1) {
        await run('sleep', { ms: 5 * SECOND });
        await check();
      }
      if (!online) await offer({ resumeHotspot: true });
    } finally { looking = false; }
  }
  async function phoneOnHotspot() {
    return now() - phoneHeard < 2 * MINUTE || /^Station /m.test((await run('hotspot-phones', { device: hotspot.device })).out);
  }

  async function step() {
    await check();
    if (leftover || setup === 'off') return;
    if (mode === 'bluetooth' && !call('bluetooth', {}).running) {
      mode = null;
      next = 0;
      end();
    }
    // NetworkManager can drop the hotspot even if there are no saved
    // networks to look for. Allow time for a transient address change.
    if (hotspot && !online) {
      if (call('addresses', {}).some(card => card.device === hotspot.device)) hotspot.missingSince = null;
      else {
        hotspot.missingSince ??= now();
        if (now() - hotspot.missingSince >= HOTSPOT_LOST) {
          await close();
          next = 0;
        }
      }
    }
    const needed = online ? !claimed()
      : (offered || now() - since >= patience) && (wifi.supported() || !claimed());
    if (!needed) return stop();
    if (online && hotspot && !await close()) return;
    if (mode) {
      offered = true;
      if (!online && now() >= next) await lookForKnown();
    } else if (now() >= next) await offer();
  }

  async function join(ssid, password) {
    joining = true;
    error = null;
    try {
      const back = !!hotspot;
      if (back && !await close()) {
        error = 'The kiosk could not close its setup Wi-Fi. Try again.';
        return { ok: false };
      }
      // The radio heard nothing while the hotspot was up.
      if (back || !networks.some(network => network.ssid === ssid)) await wifi.networks();
      const result = await wifi.connect(ssid, password);
      if (!result.ok) error = result.error;
      await check();
      if (back && !online) await offer({ resumeHotspot: true });
      return result;
    } finally { joining = false; }
  }

  // The transport says so, or the hotspot's own addresses do. Once there is any
  // other network, a request may come from there.
  function near(req) {
    if (req.via === 'bluetooth') return true;
    return !!hotspot && !outside().length && call('addresses', {}).some(({ device, address, prefix }) =>
      device === hotspot.device && sameNetwork(address, req.peer, prefix));
  }
  function nearby(req) {
    return headless && offered && !claimed() && now() - started < NEARBY && near(req);
  }
  function allows(key, req) {
    if (key !== READ && key !== JOIN) return false;
    if (nearby(req)) return true;
    const given = req.headers['x-network-token'];
    return (offered || (key === READ && now() - ended < RESULT)) && typeof given === 'string' &&
      codes.some(({ value, at }) => now() - at < CODE && call('equal', { a: value, b: given }));
  }
  function code() {
    while (codes.length && now() - codes[0].at >= CODE) codes.shift();
    if (!codes.length || now() - codes.at(-1).at >= NEW_CODE) codes.push({ value: call('randomToken', {}), at: now() });
    return codes.at(-1).value;
  }

  async function status() {
    return {
      online: !!online, mode: offered ? mode : null,
      ssid: online && wifi.supported() ? (await wifi.status()).connectedSsid : null, error,
      networks: networks.map(({ ssid, signal, security }) => ({ ssid, signal, secured: security !== '--' })),
      addresses: online ? addresses() : [],
    };
  }

  function mount(api) {
    api.get('/api/network', async (req, res) => {
      if (near(req)) phoneHeard = now();
      if (!setup || online === null) await alone(check);
      if (wifi.supported() && !hotspot && now() - listed >= MINUTE) await readNetworks();
      res.json(await status());
    });
    const connect = answer => async (req, res) => {
      const { ssid, password = '' } = req.body || {};
      if (!validNetwork(ssid, password)) return res.status(400).json({ error: 'Enter a valid Wi-Fi name and password.' });
      if (joining) return res.status(409).json({ error: 'The kiosk is already joining a network.' });
      joining = true;
      if (hotspot && req.via === 'network') {
        // The answer must reach the phone before its Wi-Fi goes away.
        void alone(async () => { await run('sleep', { ms: 1500 }); await join(ssid, password); }).catch(() => { joining = false; });
        return res.status(202).json({ accepted: true });
      }
      const { ok } = await alone(() => join(ssid, password));
      await answer(res.status(ok ? 200 : 502), ok);
    };
    api.post('/api/network/join', connect(async res => res.json(await status())));
    // The kiosk's own settings, and phones that sign in to it.
    api.get('/api/wifi/status', async (req, res) => res.json(await wifi.status()));
    api.get('/api/wifi/networks', async (req, res) => {
      if (hotspot) return res.json({ supported: true, networks });
      const { ok, networks: found, error: reason } = await readNetworks();
      if (!ok) return res.status(502).json({ error: reason });
      res.json({ supported: true, networks: found });
    });
    api.post('/api/wifi/connect', connect(async (res, ok) => res.json(ok ? { ok: true } : { error })));
  }

  return {
    mount, allows, nearby, addresses,
    status: req => ({ ...(offered && { networkSetup: true }), ...(nearby(req) && { nearbySetup: true }) }),
    // Every few seconds.
    async watch() { if (setup && !busy) await alone(step); },
    // For this computer's own screen and nothing else: it has the codes.
    screen: () => setup && {
      offline: online === false, joining, looking: looking || !!leftover, failed: !!error, waiting: !offered && setup !== 'off' && wifi.supported(),
      hotspot: hotspot && offered ? { ssid: own.ssid, qr: `WIFI:T:WPA;S:${own.ssid};P:${own.password};;` } : null,
      code: offered && !joining ? { bluetooth: mode === 'bluetooth', networkToken: code() } : null,
    },
  };
}

module.exports = { createNetwork };
