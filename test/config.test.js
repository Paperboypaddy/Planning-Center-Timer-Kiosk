'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { defaults, normalize, loadConfig, saveConfig } = require('../server/config');

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-')), name);
}

test('defaults', () => {
  assert.deepEqual(defaults(), {
    activeServiceId: null,
    services: [],
    tv: { autoOn: false, leadMinutes: 30 },
    reboot: { cron: null },
    admin: { username: null, passwordHash: null },
    operators: [],
    nativeDisplays: [],
    update: { includePrereleases: false },
    organization: null,
    church: null,
    pco: { apiKey: null },
  });
});

test('normalize keeps TV and reboot settings and drops retired Live settings', () => {
  const cfg = normalize({
    urlTemplate: 'https://x/{serviceId}', defaultDisplayType: 'Lower Third', defaultTheme: 'dark',
    services: [{ id: 'a', serviceId: '1', displayType: 'countdown', countdownMode: 'End item on time' }],
    tv: { autoOn: true, leadMinutes: 45 },
    reboot: { cron: '30 4 * * *' },
  });
  assert.equal(cfg.tv.autoOn, true);
  assert.equal(cfg.tv.leadMinutes, 45);
  assert.equal(cfg.reboot.cron, '30 4 * * *');
  assert.equal(normalize({ reboot: { cron: 'garbage' } }).reboot.cron, 'garbage');
  for (const key of ['urlTemplate', 'defaultDisplayType', 'defaultTheme']) assert.equal(key in cfg, false);
  assert.deepEqual(Object.keys(cfg.services[0]).sort(), ['id', 'name', 'serviceId', 'serviceTypeId']);
});

test('normalize migrates the old HH:MM reboot.at into a daily cron', () => {
  assert.equal(normalize({ reboot: { at: '04:30' } }).reboot.cron, '30 4 * * *');
  assert.equal(normalize({ reboot: { at: null } }).reboot.cron, null);
});

test('normalize keeps serviceTypeId on services', () => {
  const cfg = normalize({ services: [{ id: 'a', serviceId: '1', serviceTypeId: '100' }] });
  assert.equal(cfg.services[0].serviceTypeId, '100');
  assert.equal(normalize({ services: [{ id: 'a', serviceId: '1' }] }).services[0].serviceTypeId, null);
});

test('normalize keeps the admin account', () => {
  const cfg = normalize({ admin: { username: 'admin', passwordHash: '$2a$10$abc' } });
  assert.equal(cfg.admin.username, 'admin');
  assert.equal(cfg.admin.passwordHash, '$2a$10$abc');
  assert.deepEqual(normalize({}).admin, { username: null, passwordHash: null });
});

test('normalize keeps the prerelease update toggle', () => {
  assert.equal(normalize({ update: { includePrereleases: true } }).update.includePrereleases, true);
  assert.equal(normalize({}).update.includePrereleases, false);
});

test('normalize keeps well-formed services', () => {
  const cfg = normalize({
    activeServiceId: 'a',
    services: [
      { id: 'a', name: 'Sunday 9am', serviceId: '111' },
      { id: 'b', name: 'Wed night', serviceId: '222' },
    ],
  });
  assert.equal(cfg.activeServiceId, 'a');
  assert.equal(cfg.services.length, 2);
});

test('normalize drops malformed services and assigns missing ids', () => {
  const cfg = normalize({
    services: [
      { name: 'no id', serviceId: '' },
      { name: 'ok', serviceId: '123' },
      null,
      'junk',
    ],
  });
  assert.equal(cfg.services.length, 1);
  assert.equal(cfg.services[0].name, 'ok');
  assert.ok(cfg.services[0].id);
});

test('normalize clears activeServiceId when it does not match a service', () => {
  const cfg = normalize({ activeServiceId: 'missing', services: [{ id: 'a', serviceId: '1' }] });
  assert.equal(cfg.activeServiceId, null);
});

test('loadConfig returns defaults when file is missing or corrupt', () => {
  const missing = tmpFile('nope.json');
  assert.deepEqual(loadConfig(missing), defaults());
  const corrupt = tmpFile('corrupt.json');
  fs.writeFileSync(corrupt, 'not json{');
  assert.deepEqual(loadConfig(corrupt), defaults());
});

test('saveConfig then loadConfig round-trips', () => {
  const file = tmpFile('cfg.json');
  const cfg = normalize({
    activeServiceId: 'a',
    services: [{ id: 'a', name: 'Sunday 9am', serviceId: '90197325' }],
  });
  saveConfig(file, cfg);
  const loaded = loadConfig(file);
  assert.deepEqual(loaded, cfg);
  assert.equal(fs.existsSync(`${file}.tmp`), false, 'temp file cleaned up');
});
