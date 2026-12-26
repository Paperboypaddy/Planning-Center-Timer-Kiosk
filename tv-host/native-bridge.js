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
  if (!process.env.TV_HOST_RELEASE && call('qaPco', {}) === true) return require('./qa-pco').fixture(args);
  const { sendHttp } = globalThis.TVNative;
  // Commands and cues go on while Planning Center answers. Only Android TV waits.
  if (typeof sendHttp === 'function') return new Promise(resolve => sendHttp(JSON.stringify(args), resolve)).then(unwrap);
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
// JavaScriptCore and V8 return results on its serial host queue via a callback.
// Other native runtimes expose the same operation as a promise directly.
function cueOutput(native) {
  if (typeof native.sendCue !== 'function') return native.cueHttp;
  return (address, port, method, path, body) => new Promise((resolve, reject) => {
    native.sendCue(JSON.stringify({ address, port, method, path, body }), accepted => {
      if (accepted === true) resolve();
      else reject(new Error('ProPresenter request failed.'));
    });
  });
}
// The native clock measures intervals including sleep, independent of UTC.
function elapsedMs() {
  return call('elapsedMs', {});
}
module.exports = { elapsedMs, call, fetchJson, nativeFetch, run, cueOutput };
