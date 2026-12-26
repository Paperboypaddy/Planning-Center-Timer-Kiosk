'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../tv-host/linux/config');
const { cronFromTime, parseCron } = require('../tv-host/linux/cron');

const empty = { admin: null, operators: [], services: [], nativeDisplays: [], organization: null, church: null, pco: { apiKey: null },
  tv: { autoOn: false, leadMinutes: 30 }, reboot: { cron: null }, update: { includePrereleases: false } };

test('a missing config or empty legacy administrator allows first setup', () => {
  for (const value of [undefined, null, 'junk', 7, [], { services: 'x', operators: {}, admin: { username: null, passwordHash: null } }]) assert.deepEqual(normalize(value), empty);
});

test('a partial administrator does not reset the kiosk to first setup', () => {
  for (const admin of ['owner', [], { username: 'owner' }, { username: '', passwordHash: 'saved' }, { passwordHash: 'saved' }]) {
    assert.throws(() => normalize({ admin }), /Restore the administrator/);
  }
});

test('a config from an older kiosk keeps accounts, services, TVs and schedules', () => {
  const tokenHash = 'a'.repeat(64);
  const config = normalize({
    urlTemplate: 'https://x/{serviceId}', defaultTheme: 'dark', activeServiceId: 'a',
    admin: { username: 'admin', passwordHash: '$2a$10$abc' },
    operators: [{ username: 'Robin', role: 'viewer', passwordHash: '$2a$10$def' }, { username: 'admin', role: 'admin', passwordHash: 'x' }, { username: 'x', role: 'owner', passwordHash: 'x' }],
    services: [{ id: 'a', serviceId: '1', serviceTypeId: '100', displayType: 'countdown' }, { name: 'no id', serviceId: '' }, { name: 'ok', serviceId: '123' }, null, 'junk'],
    nativeDisplays: [{ id: '1', name: 'Lobby', tokenHash, extra: 1 }, { id: '2', name: 'Bad', tokenHash: 'x' }],
    church: { id: '77', admins: ['501', 'x'], newPeople: 'viewer', people: [{ id: '502', name: 'Robin Example', role: 'none' },
      { id: '503', name: 'Kim Example', role: 'owner' }, { id: 'x', name: 'Nobody' }, { id: '504' }] }, organization: 'Example Church', pco: { apiKey: 'old-key' },
    tv: { autoOn: true, leadMinutes: 45 }, reboot: { at: '04:30' }, update: { includePrereleases: true },
  });
  assert.deepEqual(config.admin, { username: 'admin', role: 'admin', passwordHash: '$2a$10$abc' });
  assert.deepEqual(config.operators, [{ username: 'Robin', role: 'viewer', passwordHash: '$2a$10$def' }]);
  assert.deepEqual(config.services[0], { id: 'a', name: '1', serviceId: '1', serviceTypeId: '100' });
  assert.equal(config.services.length, 2);
  assert.ok(config.services[1].id);
  assert.deepEqual(config.nativeDisplays, [{ id: '1', name: 'Lobby', tokenHash }]);
  assert.deepEqual(config.church, { id: '77', admins: ['501'], newPeople: 'viewer',
    people: [{ id: '502', name: 'Robin Example', role: 'none' }, { id: '503', name: 'Kim Example' }] });
  assert.equal(config.organization, 'Example Church');
  assert.equal(config.pco.apiKey, 'old-key');
  assert.deepEqual(config.tv, { autoOn: true, leadMinutes: 45 });
  assert.equal(config.reboot.cron, '30 4 * * *');
  assert.equal(config.update.includePrereleases, true);
  assert.deepEqual(Object.keys(config).sort(), Object.keys(empty).sort());
  assert.deepEqual(normalize(config), config);
});

test('single device control is opt-in and never restores a previous controller', () => {
  for (const value of [false, 1, 'true', {}, null]) {
    assert.deepEqual(normalize({ singleController: value, holder: 'somebody' }), empty);
  }
  assert.deepEqual(normalize({ singleController: true, holder: 'somebody' }), { ...empty, singleController: true });
});

test('only a private connection and well-formed per-service cues survive normalization', () => {
  const cue = { id: 'welcome', itemId: '45', when: 'start', action: 'stage', value: 'Welcome' };
  const proPresenter = { address: '172.31.0.1', port: 1025 };
  const saved = normalize({ proPresenter: { ...proPresenter, path: '/other' }, cuesRevision: 'abc',
    services: [{ id: 'a', serviceId: '1', cues: [{ ...cue, extra: true }] }] });
  assert.deepEqual(saved.proPresenter, proPresenter);
  assert.equal(saved.cuesRevision, 'abc');
  assert.deepEqual(saved.services[0].cues, [cue]);
  assert.deepEqual(normalize(saved), saved);
  saved.proPresenter.address = '172.32.0.1';
  saved.services[0].cues.push(cue);
  const restored = normalize(saved);
  assert.equal(restored.proPresenter, undefined);
  assert.deepEqual(restored.services[0].cues, []);
});

test('cron expressions match the minutes they name', () => {
  // 2026-08-09 is a Sunday.
  const at = (expression, date) => parseCron(expression)(new Date(date));
  assert.equal(at('30 4 * * *', '2026-08-09T04:30:20'), true);
  assert.equal(at('30 4 * * *', '2026-08-09T04:31:00'), false);
  assert.equal(at('*/15 1-3 * * *', '2026-08-09T02:45:00'), true);
  assert.equal(at('*/15 1-3 * * *', '2026-08-09T04:45:00'), false);
  assert.equal(at('5/20 * * * *', '2026-08-09T04:25:00'), true);
  for (const weekday of ['0', '7', 'sun', 'SAT,SUN', '5-7']) assert.equal(at(`0 6 * * ${weekday}`, '2026-08-09T06:00:00'), true, weekday);
  assert.equal(at('0 6 * * 1-5', '2026-08-09T06:00:00'), false);
  assert.equal(at('0 6 ? AUG *', '2026-08-09T06:00:00'), true);
  assert.equal(at('0 6 * JAN-MAR *', '2026-08-09T06:00:00'), false);
  // Either day field is enough when both are limited.
  assert.equal(at('0 6 1 * SUN', '2026-08-09T06:00:00'), true);
  assert.equal(at('0 6 9 * MON', '2026-08-09T06:00:00'), true);
  assert.equal(at('0 6 1 * MON', '2026-08-09T06:00:00'), false);
  for (const bad of ['', 'garbage', '* * * *', '* * * * * *', '60 0 * * *', '0 24 * * *', '0 0 0 * *', '0 0 * 13 *', '0 0 * * 8', '5-1 * * * *', '*/0 * * * *', '1,,2 * * * *', '-1 * * * *', '1/2/3 * * * *', 'JAN 0 * * *']) {
    assert.equal(parseCron(bad), null, bad);
  }
});

test('a time of day becomes a daily schedule', () => {
  assert.equal(cronFromTime('06:15'), '15 6 * * *');
  for (const bad of ['24:00', '6:15', '', null, undefined, 5]) assert.equal(cronFromTime(bad), null);
});
