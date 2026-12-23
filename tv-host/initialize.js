'use strict';
const { nativeFetch } = require('./native-bridge');
globalThis.fetch = nativeFetch;
globalThis.AbortSignal = { timeout: () => undefined }; // Native HTTP enforces its own deadline.

// bcrypt's cooperative work queue has no browser timer in the TV runtime.
if (typeof globalThis.setTimeout !== 'function') globalThis.setTimeout = callback => Promise.resolve().then(callback);
