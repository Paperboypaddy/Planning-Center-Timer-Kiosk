'use strict';

// Writes the colors in tokens.json into the form each kiosk uses. Run after
// editing tokens.json:  node design/build.js   (--check fails when stale)
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { color } = require('./tokens.json');
const NOTE = 'Generated from design/tokens.json by design/build.js. Do not edit.';
const kebab = name => name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
const upper = name => name.replace(/[A-Z]/g, letter => '_' + letter).toUpperCase();
const entries = Object.entries(color);

const outputs = {
  'public/tokens.css': [`/* ${NOTE} */`, ':root {',
    ...entries.map(([name, hex]) => `  --kiosk-${kebab(name)}: ${hex.toLowerCase()};`), '}', ''],
  'apple/Shared/KioskColors.swift': [`// ${NOTE}`, 'import SwiftUI', '', 'enum KioskColors {',
    ...entries.map(([name, hex]) => {
      const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
      return `    static let ${name} = Color(red: ${r} / 255, green: ${g} / 255, blue: ${b} / 255)`;
    }), '}', ''],
  'mobile/android/tv/src/main/java/com/paperboypaddy/servicetimer/tv/KioskColors.java': [`// ${NOTE}`,
    'package com.paperboypaddy.servicetimer.tv;', '', 'final class KioskColors {', '    private KioskColors() {}',
    ...entries.map(([name, hex]) => `    static final int ${upper(name)} = 0xFF${hex.slice(1).toUpperCase()};`), '}', ''],
  'windows/ServiceTimer.Core/KioskColors.cs': [`// ${NOTE}`, 'namespace ServiceTimer;', '',
    '/// <summary>Kiosk screen colors as 0xAARRGGBB.</summary>', 'public static class KioskColors', '{',
    ...entries.map(([name, hex]) => `    public const uint ${name[0].toUpperCase() + name.slice(1)} = 0xFF${hex.slice(1).toUpperCase()};`), '}', ''],
};

function stale() {
  return Object.entries(outputs).filter(([file, lines]) => {
    try { return fs.readFileSync(path.join(root, file), 'utf8') !== lines.join('\n'); } catch { return true; }
  }).map(([file]) => file);
}
module.exports = { stale };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    if (stale().length) { console.error('Run node design/build.js: ' + stale().join(', ')); process.exit(1); }
  } else for (const [file, lines] of Object.entries(outputs)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), lines.join('\n'));
  }
}
