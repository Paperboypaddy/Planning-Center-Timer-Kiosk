'use strict';
const { call } = require('./native-bridge');
function randomBytes(count) {
  const bytes = Uint8Array.from(call('randomBytes', { count }));
  bytes.toString = encoding => encoding === 'hex' ? Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') : call('base64', { bytes: Array.from(bytes) });
  return bytes;
}
function createHash(name) {
  if (name !== 'sha256') throw new Error('Unsupported hash');
  const parts = [];
  return { update(value) { parts.push(value); return this; }, digest(format) {
    if (format !== 'hex') throw new Error('Unsupported hash encoding');
    return call('sha256Hex', { text: parts.join('') });
  } };
}
module.exports = { randomBytes, randomUUID: () => call('uuid', {}), createHash };
