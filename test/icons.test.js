'use strict';

const test = require('node:test');
const os = require('node:os');
const { main } = require('../design/icons');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inflateSync } = require('node:zlib');

// Hash the uncompressed rows, since the deflate stream depends on zlib.
function pngRows(image) {
  assert.equal(image.toString('ascii', 37, 41), 'IDAT');
  return inflateSync(image.subarray(41, 41 + image.readUInt32BE(33)));
}

function pixels(dir, kind) {
  const hash = createHash('sha256');
  if (kind === 'linux') {
    for (const size of [32, 48, 64, 128, 256, 512]) {
      hash.update(pngRows(fs.readFileSync(path.join(dir, size + 'x' + size, 'apps/com.paperboypaddy.ServiceTimer.png'))));
    }
  } else {
    hash.update(fs.readFileSync(path.join(dir, 'icon.ico')));
    const icns = fs.readFileSync(path.join(dir, 'AppIcon.icns'));
    assert.equal(icns.readUInt32BE(4), icns.length);
    for (let at = 8; at < icns.length;) {
      const len = icns.readUInt32BE(at + 4);
      assert.ok(len > 8);
      hash.update(icns.subarray(at, at + 4));
      hash.update(pngRows(icns.subarray(at + 8, at + len)));
      at += len;
    }
  }
  return hash.digest('hex');
}

// Reference pixels from the original distance-field renderer in 0382bdc.
test('every desktop icon keeps the same pixels, including small marks and plate edges', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const expected = {
    linux: 'f989424c376dd587e2f5c6ade24e688a701029dec2416f5ff59ab145729e5789',
    kiosk: '2f1c613a47895a9a4704b3a96975053d84576d44cb848d0f6d87f6e433ed0deb',
    remote: 'd98ffc28954fd17801fb319346e62d12e43f96b86e6de65130b76eee1f9dafbd',
  };
  for (const [kind, digest] of Object.entries(expected)) {
    const dir = path.join(root, kind);
    main(dir, kind);
    assert.equal(pixels(dir, kind), digest, kind);
    if (kind === 'linux') continue;
    const win = path.join(root, kind + '-win');
    main(win, kind, '--ico-only');
    assert.deepEqual(fs.readdirSync(win), ['icon.ico']);
    assert.deepEqual(fs.readFileSync(path.join(win, 'icon.ico')), fs.readFileSync(path.join(dir, 'icon.ico')));
  }
});
