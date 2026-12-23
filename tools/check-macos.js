'use strict';
// Exercise the generated launch files and Caddy proxy in a disposable directory.
// Never load a launch agent, start the desktop installer or expose a LAN port.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const https = require('node:https');
const net = require('node:net');
const { once, EventEmitter } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');

function checkLaunchFiles(dir, host) {
  const script = fs.readFileSync(path.resolve(__dirname, '../kiosk/install-macos.sh'), 'utf8');
  for (const [marker, name] of [['EOF', 'agent.plist'], ['PLIST', 'Info.plist'], ['LAUNCH', 'Kiosk']]) {
    const fragment = script.split(new RegExp("<<'?" + marker + "'?\\n"))[1].split('\n' + marker)[0];
    const content = fragment.replaceAll('$NODE_BIN', process.execPath).replaceAll('$DEST_DIR', dir)
      .replaceAll('$CONFIG_DIR', dir).replaceAll('$PANEL_HOST', host);
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    if (name === 'Kiosk') {
      assert.match(content, /^#!\/bin\/sh/);
      execFileSync('/bin/sh', ['-n', file]);
    } else {
      execFileSync('/usr/bin/plutil', ['-lint', file]);
      if (marker === 'EOF') {
        const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]));
        assert.equal(plist.EnvironmentVariables.KIOSK_PANEL_HOST, host);
        assert.equal(plist.EnvironmentVariables.KIOSK_CERT, path.join(dir, 'caddy/kiosk-cert.pem'));
        assert.equal(plist.ProgramArguments[2], '--kiosk');
      }
    }
  }
}

async function check() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Service Timer proxy '));
  const host = 'fixture.local';
  const configPath = path.join(dir, 'config.json');
  const caddy = process.argv[2] || 'caddy';
  let backend, proxy, reserved;
  try {
    checkLaunchFiles(dir, host);
    reserved = net.createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    const port = reserved.address().port;
    const env = { ...process.env, HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir,
      KIOSK_PORT: '0', KIOSK_PANEL_PORT: String(port), KIOSK_PANEL_HOST: host };
    Object.assign(process.env, { KIOSK_PANEL_HOST: host, KIOSK_PANEL_PORT: String(port),
      KIOSK_CERT: path.join(dir, 'caddy/kiosk-cert.pem') });
    const { app } = createApp({ config: loadConfig(configPath), configPath,
      kiosk: Object.assign(new EventEmitter(), { navigate: async () => {} }),
      cec: { isAvailable: () => false }, wifi: { isAvailable: () => false } });
    backend = app.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    env.KIOSK_PORT = String(backend.address().port);
    reserved.close();
    const install = () => execFileSync(process.execPath, [path.resolve(__dirname, '../kiosk/setup.js'), dir], { env });
    install();
    const cert = fs.readFileSync(process.env.KIOSK_CERT);
    install();
    assert.deepEqual(fs.readFileSync(process.env.KIOSK_CERT), cert);
    const file = path.join(dir, 'Caddyfile');
    const config = fs.readFileSync(file, 'utf8');
    assert.ok(config.startsWith(':' + port + ' {'));
    const isolated = config.replace(' {\n', ' {\n    bind 127.0.0.1\n');
    fs.writeFileSync(file, '{\n  admin off\n  auto_https off\n}\n' + isolated);
    execFileSync(caddy, ['validate', '--config', file], { env, cwd: dir, stdio: 'pipe' });
    proxy = spawn(caddy, ['run', '--config', file], { env, cwd: dir, stdio: 'ignore' });
    await once(proxy, 'spawn');
    const get = () => new Promise((resolve, reject) => {
      const req = https.get({ hostname: '127.0.0.1', servername: host, ca: cert, port,
        path: '/api/pairing/qr', agent: false, timeout: 3000 }, res => {
        let text = '';
        res.on('data', part => { text += part; });
        res.on('end', () => {
          try { assert.equal(res.statusCode, 200); resolve(JSON.parse(text)); }
          catch (error) { reject(error); }
        });
      });
      req.on('timeout', () => req.destroy(Error('Proxy timeout')));
      req.on('error', reject);
    });
    let qr;
    for (let n = 0; n < 40; n++) {
      try { qr = await get(); break; }
      catch (err) { if (err.code !== 'ECONNREFUSED' || proxy.exitCode !== null) throw err; }
      await pause(100);
    }
    assert.ok(qr?.setupRequired);
    const params = new URL(qr.locator).searchParams;
    assert.equal(params.get('address'), 'https://' + host + ':' + port);
    assert.equal(params.get('id'), crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('base64'));
    console.log('PASS macOS plists, panel launcher syntax, repeated provisioning, Caddy TLS proxy, advertised address and certificate');
  } finally {
    if (proxy?.pid && proxy.exitCode === null && proxy.signalCode === null) {
      const done = once(proxy, 'exit');
      proxy.kill();
      await done;
    }
    if (reserved?.listening) reserved.close();
    backend?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
check().catch(error => { console.error(error.message); process.exitCode = 1; });
