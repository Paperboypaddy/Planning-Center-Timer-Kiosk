'use strict';
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { buildSync } = require('esbuild');

// Fixtures consume exactly the app bundle without starting another Node
// process or writing a temporary file for every test suite.
function buildHost(platform, output, release = false) {
  if (platform && platform !== 'linux') throw new Error('Unknown host platform: ' + platform);
  const linux = platform === 'linux';
  // Apps ship just the JS file. Keep third-party notices in it.
  const notices = [path.join(__dirname, '../server/vendor/qrcode-generator.LICENSE')];
  if (!linux) notices.push(path.resolve(require.resolve('bcryptjs'), '../../LICENSE'));
  const crypto = path.join(__dirname, 'crypto-shim.js');
  const result = buildSync({
    absWorkingDir: path.resolve(__dirname, '..'), entryPoints: ['tv-host/runtime.js'],
    ...(output ? { outfile: path.resolve(output) } : { write: false }),
    minify: true, legalComments: 'inline',
    footer: { js: notices.map(file => '/*!\n' + readFileSync(file, 'utf8') + '\n*/').join('\n') },
    bundle: true, platform: 'browser', format: 'iife', target: 'es2021',
    alias: { 'node:crypto': crypto, crypto, 'node:fs': path.join(__dirname, 'fs-shim.js'),
      ...(linux && { bcryptjs: path.join(__dirname, 'linux/bcrypt.js') }) },
    inject: [path.join(__dirname, 'initialize.js')],
    define: { 'process.env.KIOSK_PCO_API_BASE': 'undefined', 'process.env.TV_HOST_LINUX': String(linux),
      'process.env.TV_HOST_RELEASE': String(release), ...(release && { 'globalThis.TVNativeDemo': 'false' }) },
  });
  if (!output) return result.outputFiles[0].text;
}

module.exports = { buildHost };
if (require.main === module) {
  const args = process.argv.slice(2);
  const release = args.at(-1) === '--release';
  if (release) args.pop();
  const [output, platform] = args;
  if (!output || args.length > 2 || (platform && platform !== 'linux')) throw new Error('Usage: node tv-host/build.js <output file> [linux] [--release]');
  buildHost(platform, output, release);
}
