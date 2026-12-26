'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKiosk } = require('./helpers/kiosk');

function zone(t, name) {
  const previous = process.env.TZ;
  process.env.TZ = name;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

for (const [name, day, before, after] of [
  ['America/New_York', '2026-11-01', '-04:00', '-05:00'],
  ['Australia/Lord_Howe', '2026-04-05', '+11:00', '+10:30'],
]) {
  test(`a scheduled restart in ${name} runs once when the clocks go back`, async t => {
    zone(t, name);
    let time = Date.parse(day + 'T01:45:10' + before);
    const fixture = createKiosk({ device: { canReboot: true }, now: () => time });
    const first = fixture.boot();
    await first.local('settings', { rebootCron: '01:45' });
    await first.tick();
    assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
    const restarted = fixture.boot();
    time = Date.parse(day + 'T01:45:10' + after);
    await restarted.tick();
    assert.equal(fixture.ran.length, 1);
    // A different minute later that morning must still work.
    await restarted.local('settings', { rebootCron: '0 2 * * SUN' });
    time = Date.parse(day + 'T02:00:00' + after);
    await restarted.tick();
    assert.equal(fixture.ran.length, 2);
  });
}

test('a skipped local restart time does not fire an hour late', async t => {
  zone(t, 'America/New_York');
  let time = Date.parse('2026-03-08T01:59:30-05:00');
  const fixture = createKiosk({ device: { canReboot: true }, config: { reboot: { at: '02:00' } }, now: () => time });
  const kiosk = fixture.boot();
  await kiosk.tick();
  time += 30000;
  await kiosk.tick();
  assert.deepEqual(fixture.ran, []);
  time = Date.parse('2026-03-09T02:00:10-04:00');
  await kiosk.tick();
  assert.deepEqual(fixture.ran, [{ name: 'reboot' }]);
});
