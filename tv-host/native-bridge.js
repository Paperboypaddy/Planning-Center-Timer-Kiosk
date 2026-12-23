'use strict';

function call(method, args) {
  const response = JSON.parse(globalThis.TVNative.call(method, JSON.stringify(args)));
  if (!response.ok) throw new Error('TV platform operation failed.');
  return response.value;
}
function http(args) {
  if (globalThis.TVNativeDemo === true) return require('./demo-pco').fixture(args);
  return call('qaPco', {}) === true ? require('./qa-pco').fixture(args) : call('http', args);
}
function fetchJson(method, url, headers, body) {
  const response = http({ method, url, headers, body });
  if (response.status < 200 || response.status >= 300) {
    const error = new Error('Planning Center request failed.');
    try {
      if (response.status === 400 && JSON.parse(response.body).error === 'invalid_grant') error.code = 'invalid_grant';
    } catch { /* Never return upstream response contents. */ }
    throw error;
  }
  return response.body ? JSON.parse(response.body) : {};
}
function nativeFetch(url, { headers = {}, method = 'GET', body } = {}) {
  const response = http({ method, url, headers, body });
  return Promise.resolve({ ok: response.status >= 200 && response.status < 300, status: response.status,
    headers: { get: name => response.headers?.[name.toLowerCase()] || null }, json: async () => JSON.parse(response.body) });
}
module.exports = { call, fetchJson, nativeFetch };
