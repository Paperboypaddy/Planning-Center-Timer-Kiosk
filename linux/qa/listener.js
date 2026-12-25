'use strict';

// Checks a running kiosk from outside: node linux/qa/listener.js <port>
// Needs Node.js 24, whose OpenSSL knows the post-quantum key exchange.
const assert = require('node:assert/strict');
const https = require('node:https');
const tls = require('node:tls');

const port = Number(process.argv[2]);
const connect = options => new Promise((resolve, reject) => {
  const socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false, ...options }, () => {
    const result = { protocol: socket.getProtocol() };
    socket.destroy();
    resolve(result);
  });
  socket.on('error', reject);
});
const get = path => new Promise((resolve, reject) => {
  https.get({ host: '127.0.0.1', port, path, rejectUnauthorized: false }, res => {
    let text = '';
    res.on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', text }));
  }).on('error', reject);
});

(async () => {
  // A client that offers nothing else can only connect with this group.
  assert.equal((await connect({ ecdhCurve: 'X25519MLKEM768' })).protocol, 'TLSv1.3');
  assert.equal((await connect({ ecdhCurve: 'X25519' })).protocol, 'TLSv1.3');
  // TLS 1.2 also needs the curve of the kiosk's own certificate.
  assert.equal((await connect({ maxVersion: 'TLSv1.2', ecdhCurve: 'X25519:P-256' })).protocol, 'TLSv1.2');

  const status = await get('/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(JSON.parse(status.text).setupRequired, false);
  assert.equal((await get('/api/timer')).status, 401);
  for (const path of ['/', '/kiosk', '/index.html', '/api/../']) {
    const page = await get(path);
    assert.ok(page.status >= 400, `${path} answered ${page.status}`);
    assert.doesNotMatch(page.type, /html/, path);
  }
  console.log('The kiosk answers paired apps only, and uses X25519MLKEM768 when offered.');
})().catch(error => { console.error(error); process.exit(1); });
