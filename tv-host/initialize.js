'use strict';
const { nativeFetch, elapsedMs } = require('./native-bridge');
globalThis.fetch = nativeFetch;
// Native HTTP bounds each individual request. A plan can span many requests,
// so the bundle also needs one deadline for the entire operation.
globalThis.AbortSignal = { timeout(ms) {
  const deadline = elapsedMs() + ms;
  return { get aborted() { return elapsedMs() >= deadline; } };
} };

// bcrypt's cooperative work queue has no browser timer in the TV runtime.
if (typeof globalThis.setTimeout !== 'function') globalThis.setTimeout = callback => Promise.resolve().then(callback);
