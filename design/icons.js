'use strict';

// Draws the Service Timer mark (the same one the phone and TV apps use) at
// every size the desktop apps need, with no dependencies:
//   icon.ico              Windows executable and tray
//   AppIcon.icns          macOS app
//   48x48/apps/*.png      Linux icon theme, with "linux"
// The remote control apps use the same mark on a violet plate.
//
// Usage: node design/icons.js <outputFolder> [kiosk | remote | linux] [--ico-only]
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BACK = [11, 14, 22];
const REMOTE_BACK = [58, 49, 148];
const RING = [170, 178, 255];
const PLAY = [247, 248, 255];
const DOT = [113, 226, 198];

// Signed distances in the mark's own 1024-unit space; negative is inside.
function ring(x, y, extra) {
  const dx = x - 512, dy = y - 512;
  const turn = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
  const end = 280.8 * Math.PI / 180;
  if (turn <= end) return Math.abs(Math.hypot(dx, dy) - 281.5) - 36 - extra;
  const cap = angle => Math.hypot(dx - 281.5 * Math.sin(angle), dy + 281.5 * Math.cos(angle)) - 36 - extra;
  return Math.min(cap(0), cap(end));
}
const points = [[468, 414], [468, 610], [630, 512]];
function play(x, y, extra) {
  let inside = true, distance = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % 3];
    const ex = bx - ax, ey = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
    distance = Math.min(distance, Math.hypot(x - ax - ex * t, y - ay - ey * t));
    if (ex * (y - ay) - ey * (x - ax) > 0) inside = false;
  }
  return (inside ? -distance : distance) - 22 - extra;
}
const dot = (x, y, extra) => Math.hypot(x - 328, y - 302) - 39.5 - extra;
function plate(x, y, margin, radius) {
  const half = 512 - margin - radius;
  const qx = Math.abs(x - 512) - half, qy = Math.abs(y - 512) - half;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function render(size, { margin = 0, radius = 200, back = BACK } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const unit = 1024 / size;
  const cover = distance => Math.max(0, Math.min(1, 0.5 - distance / unit));
  const zoom = 1024 / (1024 - margin * 2);
  // Thin lines vanish at tray sizes, so small marks are drawn heavier.
  const extra = size <= 36 ? 16 : size <= 64 ? 8 : 0;
  // Skip distance calculations outside the shapes. Include the entire
  // half-pixel antialiasing fringe, in the mark's coordinate system.
  const pad = extra + unit * zoom / 2;
  const inner = (281.5 - 36 - pad) ** 2, outer = (281.5 + 36 + pad) ** 2;
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    const x = (px + 0.5) * unit, y = (py + 0.5) * unit;
    const mx = 512 + (x - 512) * zoom, my = 512 + (y - 512) * zoom;
    const at = (py * size + px) * 4;
    const r2 = (mx - 512) ** 2 + (my - 512) ** 2;
    const arc = r2 >= inner && r2 <= outer ? cover(ring(mx, my, extra) / zoom) : 0;
    const triangle = mx >= 446 - pad && mx <= 652 + pad && Math.abs(my - 512) <= 120 + pad
      ? cover(play(mx, my, extra) / zoom) : 0;
    const circle = Math.abs(mx - 328) <= 39.5 + pad && Math.abs(my - 302) <= 39.5 + pad
      ? cover(dot(mx, my, extra) / zoom) : 0;
    for (let i = 0; i < 3; i++) {
      let value = back[i] + (RING[i] - back[i]) * arc;
      value += (PLAY[i] - value) * triangle;
      value += (DOT[i] - value) * circle;
      rgba[at + i] = Math.round(value);
    }
    rgba[at + 3] = Math.round(255 * cover(plate(x, y, margin, radius)));
  }
  return rgba;
}

function png(size, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function crc(data) {
  let value = ~0;
  for (const byte of data) { value ^= byte; for (let i = 0; i < 8; i++) value = value >>> 1 ^ (value & 1 ? 0xEDB88320 : 0); }
  return ~value >>> 0;
}

// One 32-bit bitmap entry, bottom-up BGRA followed by an empty mask.
function bitmap(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const from = ((size - 1 - y) * size + x) * 4;
    pixels.set([rgba[from + 2], rgba[from + 1], rgba[from], rgba[from + 3]], (y * size + x) * 4);
  }
  return Buffer.concat([header, pixels, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}
function ico(sizes, back) {
  const images = sizes.map(size => bitmap(size, render(size, { back })));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    head.set([size % 256, size % 256, 0, 0, 1, 0, 32, 0], at);
    head.writeUInt32LE(images[i].length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += images[i].length;
  });
  return Buffer.concat([head, ...images]);
}

// Each entry is a PNG. The names are Apple's codes for the sizes.
function icns(back) {
  const sizes = { icp4: 16, icp5: 32, ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
  const block = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 'latin1');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  const images = Object.fromEntries([...new Set(Object.values(sizes))].map(size => [size, png(size, render(size, { margin: 100, radius: 185, back }))]));
  return block('icns', Buffer.concat(Object.entries(sizes).map(([type, size]) => block(type, images[size]))));
}

function main(out, kind, option) {
  if (!out) throw new Error('Usage: node design/icons.js <outputFolder> [kiosk | remote | linux] [--ico-only]');
  const back = kind === 'remote' ? REMOTE_BACK : BACK;
  fs.mkdirSync(out, { recursive: true });
  if (kind === 'linux') {
    for (const size of [32, 48, 64, 128, 256, 512]) {
      const folder = path.join(out, `${size}x${size}`, 'apps');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'com.paperboypaddy.ServiceTimer.png'), png(size, render(size, { margin: 40, radius: 200, back })));
    }
    return;
  }
  fs.writeFileSync(path.join(out, 'icon.ico'), ico([256, 64, 48, 32, 24, 16], back));
  if (option !== '--ico-only') fs.writeFileSync(path.join(out, 'AppIcon.icns'), icns(back));
}

module.exports = { main };
if (require.main === module) main(...process.argv.slice(2));
