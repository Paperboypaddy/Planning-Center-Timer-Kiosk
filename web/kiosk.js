'use strict';

const https = require('node:https');
const tls = require('node:tls');
const { createHash } = require('node:crypto');

// A kiosk has a self-signed certificate. Use the identity from its screen,
// just like a paired phone. Do not give HTTP the socket until the pin matches.
function pinnedKiosk(address, fingerprint) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + '/') {
    throw new Error('Use only the HTTPS address and port of the kiosk.');
  }
  const hex = /^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(fingerprint);
  const pin = hex ? Buffer.from(fingerprint.replaceAll(':', ''), 'hex') : Buffer.from(fingerprint, 'base64');
  if (pin.length !== 32 || (!hex && pin.toString('base64') !== fingerprint)) {
    throw new Error('Use the SHA-256 fingerprint from the kiosk.');
  }

  function connect(options, ready) {
    const socket = tls.connect({
      host: options.hostname, port: options.port, rejectUnauthorized: false,
      minVersion: 'TLSv1.2',
    });
    const fail = error => ready(error);
    socket.once('error', fail);
    socket.setTimeout(4000, () => socket.destroy(new Error('Connection timed out')));
    socket.once('secureConnect', () => {
      const raw = socket.getPeerCertificate().raw;
      if (!raw || !createHash('sha256').update(raw).digest().equals(pin)) {
        socket.destroy();
        ready(Object.assign(new Error('Kiosk certificate changed'), { code: 'certificate_changed' }));
        return;
      }
      socket.off('error', fail);
      socket.setTimeout(0);
      ready(null, socket);
    });
  }

  function dispatch({ method, path, body, headers, signal }) {
    const data = body === undefined ? '' : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const request = https.request(url, {
        method, path, signal, createConnection: connect,
        headers: { ...headers, 'Content-Length': Buffer.byteLength(data), Connection: 'close' },
      }, async response => {
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 4 * 1024 * 1024) throw new Error('Kiosk response too large');
            chunks.push(chunk);
          }
          resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks)),
            headers: { 'Set-Cookie': response.headers['set-cookie']?.[0],
              'Retry-After': response.headers['retry-after'] } });
        } catch (error) { reject(error); }
      });
      request.on('error', reject);
      request.end(data);
    });
  }
  return { address: url.origin, dispatch };
}

module.exports = { pinnedKiosk };
