'use strict';
const path = require('node:path');
const { buildSync } = require('esbuild');
const output = process.argv[2];
if (!output) throw new Error('Usage: node tv-host/build.js <output file>');
buildSync({ absWorkingDir: path.resolve(__dirname, '..'), entryPoints: ['tv-host/runtime.js'],
  outfile: path.resolve(output), bundle: true, platform: 'browser', format: 'iife', target: 'es2021',
  alias: { 'node:crypto': path.join(__dirname, 'crypto-shim.js'), crypto: path.join(__dirname, 'crypto-shim.js'), 'node:fs': path.join(__dirname, 'fs-shim.js') },
  inject: [path.join(__dirname, 'initialize.js')], define: { 'process.env.KIOSK_PCO_API_BASE': 'undefined' } });
