'use strict';

function unwrap(raw) {
  const response = JSON.parse(raw);
  if (!response.ok) throw new Error('TV platform operation failed.');
  return response.value;
}
function call(method, args) {
  return unwrap(globalThis.TVNative.call(method, JSON.stringify(args)));
}
// Slow work that must not hold up the timer and the screen. Only the Linux app
// provides it.
async function run(method, args = {}) {
  return unwrap(await globalThis.TVNative.run(method, JSON.stringify(args)));
}
function http(args) {
  if (globalThis.TVNativeDemo === true) return require('./demo-pco').fixture(args);
  if (call('qaPco', {}) === true) return require('./qa-pco').fixture(args);
  return typeof globalThis.TVNative.run === 'function' ? run('http', args) : call('http', args);
}
async function fetchJson(method, url, headers, body) {
  const response = await http({ method, url, headers, body });
  if (response.status < 200 || response.status >= 300) {
    const error = new Error('Planning Center request failed.');
    try {
      if (response.status === 400 && JSON.parse(response.body).error === 'invalid_grant') error.code = 'invalid_grant';
    } catch { /* Never return upstream response contents. */ }
    throw error;
  }
  return response.body ? JSON.parse(response.body) : {};
}
async function nativeFetch(url, { headers = {}, method = 'GET', body } = {}) {
  const response = await http({ method, url, headers, body });
  return { ok: response.status >= 200 && response.status < 300, status: response.status,
    headers: { get: name => response.headers?.[name.toLowerCase()] || null }, json: async () => JSON.parse(response.body) };
}
module.exports = { call, fetchJson, nativeFetch, run };
