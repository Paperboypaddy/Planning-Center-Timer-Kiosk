'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('../tv-host/linux/scheduler');
const { parseCron } = require('../tv-host/linux/cron');

const minute = 60000;
const start = new Date(2026, 7, 9, 9, 0).getTime();
const plan = id => ({ id, serviceId: id, serviceTypeId: '10' });
const at = (minutes, timeType = 'service') => ({ timeType, startsAt: new Date(start + minutes * minute).toISOString() });

// Drive the same scheduler that the Linux bundle ticks every 30 seconds.
function clock(plans, options = {}) {
  let time = start;
  const config = { services: Object.keys(plans).map(plan), tv: { autoOn: true, leadMinutes: 0 }, reboot: { cron: null } };
  const reads = [], power = [];
  const scheduler = createScheduler({
    config: () => config,
    saveServices: services => { config.services = services; },
    pco: {
      async listPlanTimes(id) {
        reads.push(id);
        return typeof plans[id] === 'function' ? plans[id]() : plans[id];
      },
    },
    credential: async () => 'synthetic',
    powerOn: async () => { power.push(time); return { ok: true }; },
    now: () => time,
    ...options,
  });
  return { config, reads, power, tick(minutes) {
    time = start + minutes * minute;
    return scheduler.tick();
  } };
}

test('a past rehearsal does not hide a service inside the same five-minute cache window', async () => {
  const { tick, reads, power } = clock({
    Sunday: [at(2), at(-1.5, 'rehearsal'), at(0, 'other'), { timeType: 'service', startsAt: 'bad date' }],
    Choir: [at(0, 'rehearsal'), at(2)],
    Archived: () => { throw new Error('Plan unavailable'); },
  });
  for (const minutes of [0, 0.5, 1, 1.5, 2, 2.5]) await tick(minutes);
  assert.deepEqual(power, [start, start + 2 * minute]);
  assert.deepEqual(reads, ['Sunday', 'Choir', 'Archived']);
});

test('cached schedules follow removals and new imports between ticks', async () => {
  const plans = { Sunday: [at(0)] };
  const { config, reads, tick, power } = clock(plans);
  await tick(-1);
  config.services = [];
  await tick(0);
  assert.deepEqual(power, []);
  plans.Choir = [at(1, 'rehearsal')];
  config.services = [plan('Choir')];
  await tick(1);
  assert.deepEqual(power, [start + minute]);
  assert.deepEqual(reads, ['Sunday', 'Choir']);
});

test('an empty schedule expires after five minutes or when the computer clock moves back', async () => {
  const plans = { Sunday: [] };
  const { tick, reads, power } = clock(plans);
  await tick(-5);
  plans.Sunday = [at(0)];
  await tick(-0.5);
  await tick(0);
  plans.Sunday = [at(-10)];
  await tick(-10);
  assert.deepEqual(power, [start, start - 10 * minute]);
  assert.equal(reads.length, 3);
});

test('a failed TV command can retry until the end of the late minute, then stops', async () => {
  let attempts = 0;
  const { tick } = clock({ Sunday: [at(0), at(10)] }, {
    powerOn: async () => {
      attempts++;
      if (attempts === 2) throw new Error('HDMI unavailable');
      return { ok: attempts === 3 };
    },
  });
  for (const minutes of [0, 0.5, 1, 1]) await tick(minutes);
  assert.equal(attempts, 3);
  await tick(10);
  await tick(11.01);
  assert.equal(attempts, 4);
});

test('a plan replaced during a lookup cannot turn on the TV when the old lookup finishes', async () => {
  const plans = { Sunday: () => {
    config.services = [plan('Evening')];
    return [at(0)];
  } };
  const { config, tick, power } = clock(plans);
  plans.Evening = [at(1)];
  await tick(0);
  assert.deepEqual(power, []);
  await tick(1);
  assert.deepEqual(power, [start + minute]);
});

test('backfilling a legacy plan type respects removals while Planning Center is answering', async () => {
  const resolved = [], lookups = [];
  const { config, tick, power } = clock({}, { pco: {
    async resolveServiceTypeId(id) {
      resolved.push(id);
      if (id === 'missing') return null;
      if (id === 'removed') config.services = config.services.filter(plan => plan.serviceId !== id);
      return '42';
    },
    async listPlanTimes(id, type) {
      lookups.push([id, type]);
      return [at(0)];
    },
  } });
  config.services = ['missing', 'removed', 'kept'].map(id => ({ id, serviceId: id }));
  for (const minutes of [-1, 0, 4]) await tick(minutes);
  assert.deepEqual(config.services, [
    { id: 'missing', serviceId: 'missing' },
    { id: 'kept', serviceId: 'kept', serviceTypeId: '42' },
  ]);
  assert.deepEqual(resolved, ['missing', 'removed', 'kept', 'missing']);
  assert.deepEqual(lookups, [['kept', '42'], ['kept', '42']]);
  assert.deepEqual(power, [start]);
});

test('disabled and disconnected kiosks leave plans alone, then pick up a restored connection', async () => {
  let checks = 0;
  const { config, reads, tick, power } = clock({ Sunday: [at(0)] }, {
    credential: async () => ++checks === 1 ? null : 'synthetic',
  });
  config.tv.autoOn = false;
  await tick(-1);
  assert.equal(checks, 0);
  config.tv.autoOn = true;
  await tick(-0.5);
  assert.deepEqual(reads, []);
  await tick(0);
  assert.deepEqual(power, [start]);
});

test('turning auto-on off or changing the lead while fetching a plan takes effect before power on', async () => {
  for (const change of [{ autoOn: false }, { leadMinutes: 5 }]) {
    const { config, tick, power } = clock({ Sunday: () => {
      Object.assign(config.tv, change);
      return [at(10)];
    } });
    config.tv.leadMinutes = 10;
    await tick(0);
    assert.deepEqual(power, []);
  }
});

test('nearby starts can each wake the TV once, even inside the previous late minute', async () => {
  const { tick, power } = clock({ Sunday: [at(0), at(0.5), at(0.5), at(1)] });
  for (const minutes of [0, 0.5, 0.5, 1, 1, 1.5, 2]) await tick(minutes);
  assert.deepEqual(power, [start, start + 30000, start + minute]);
});

test('overlapping wake windows keep the full lead time for each distinct start', async () => {
  const { config, tick, power } = clock({ Sunday: [at(30, 'rehearsal'), at(45)] });
  config.tv.leadMinutes = 30;
  for (const minutes of [0, 14.5, 15, 30.5, 45]) await tick(minutes);
  assert.deepEqual(power, [start, start + 15 * minute]);
});

test('a slow Planning Center request cannot delay a scheduled reboot or start another lookup', async () => {
  let fetching, finish;
  const started = new Promise(resolve => { fetching = resolve; });
  const response = new Promise(resolve => { finish = resolve; });
  let reboots = 0;
  const { tick, reads, config, power } = clock({ Sunday: () => {
    fetching();
    return response;
  } }, { reboot: async () => { reboots++; } });
  config.reboot.cron = '0 9 * * SUN';
  const first = tick(-0.5);
  await started;
  await tick(0);
  await tick(0.5);
  finish([at(0)]);
  await first;
  assert.equal(reboots, 1);
  assert.deepEqual(reads, ['Sunday']);
  assert.deepEqual(power, [start + 30000]);
});

test('a failed restart does not suppress TV power or a later restart', async () => {
  let attempts = 0;
  const { tick, config, power } = clock({ Sunday: [at(0)] }, {
    reboot: async () => { attempts++; throw new Error('Restart unavailable'); },
  });
  config.reboot.cron = '0,1 9 * * SUN';
  for (const minutes of [0, 0.5, 1, 1.5, 2]) await tick(minutes);
  assert.equal(attempts, 2);
  assert.deepEqual(power, [start]);
});

test('a wildcard step must still match the other day field in a Linux restart schedule', () => {
  // August 9 and 16, 2026 are Sundays.
  const dates = [9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const [days, expected] of [
    ['*/1 * MON', [10, 17]],
    ['*/2 * MON', [17]],
    ['13 * */1', [13]],
    ['13-15 AUG */2', [13, 15]],
    ['13-15 AUG MON', [10, 13, 14, 15, 17]],
  ]) {
    const matches = parseCron(`0 6 ${days}`);
    assert.deepEqual(dates.filter(date => matches(new Date(2026, 7, date, 6))), expected, days);
  }
});

test('a failed read keeps a start that is already known', async () => {
  let fail = false;
  const kiosk = clock({ 1: () => { if (fail) throw new Error('Unavailable'); return [at(20)]; } });
  await kiosk.tick(0);
  fail = true;
  for (let minutes = 1; minutes <= 20; minutes++) await kiosk.tick(minutes);
  assert.deepEqual(kiosk.power, [start + 20 * minute]);
});
