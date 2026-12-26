'use strict';

async function waitFor(fn, { timeout = 5000, interval = 25 } = {}) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

module.exports = { waitFor };
