'use strict';

const { parseCron } = require('./cron');

const CACHE = 5 * 60 * 1000;
const HORIZON = 7 * 24 * 3600 * 1000;

// The app calls tick() at least once a minute. It turns the TV on before the
// next service or rehearsal and restarts the computer on schedule. A failure
// never stops the timer.
function createScheduler({ config, saveServices, pco, powerOn, credential, reboot, now = Date.now, cache = CACHE }) {
  let poweredFor = null; // Start time we last turned the TV on for.
  let rebootedAt = null; // The minute we last restarted in.
  let next = { at: -Infinity, time: null };

  async function checkReboot() {
    const { cron } = config().reboot;
    const time = now(), minute = Math.floor(time / 60000);
    if (!cron || rebootedAt === minute || !parseCron(cron)?.(new Date(time))) return;
    rebootedAt = minute;
    await reboot();
  }

  // Earliest upcoming start across every added service. Cached, because this
  // asks Planning Center.
  async function nextServiceTime(apiKey) {
    if (now() - next.at < cache) return next.time;
    let earliest = null;
    for (const service of config().services) {
      try {
        let type = service.serviceTypeId;
        if (!type) {
          type = await pco.resolveServiceTypeId(service.serviceId, { apiKey });
          if (!type) continue;
          saveServices(config().services.map(item => item.id === service.id ? { ...item, serviceTypeId: type } : item));
        }
        for (const { timeType, startsAt } of await pco.listPlanTimes(service.serviceId, type, { apiKey })) {
          const time = Date.parse(startsAt);
          if (!['service', 'rehearsal'].includes(timeType) || !(time > now() - 120000 && time < now() + HORIZON)) continue;
          if (earliest === null || time < earliest) earliest = time;
        }
      } catch { /* One unreadable plan must not hide the others. */ }
    }
    next = { at: now(), time: earliest };
    return earliest;
  }

  async function checkPower() {
    const { autoOn, leadMinutes } = config().tv;
    if (!autoOn) return;
    const apiKey = await credential();
    const start = apiKey && await nextServiceTime(apiKey);
    // The extra minute covers a lead time of zero and a late tick.
    if (!start || start === poweredFor || now() < start - leadMinutes * 60000 || now() > start + 60000) return;
    poweredFor = start;
    await powerOn();
  }

  let running = false;
  return { async tick() {
    if (running) return;
    running = true;
    try {
      for (const check of [checkReboot, checkPower]) try { await check(); } catch { /* Tried again next time. */ }
    } finally { running = false; }
  } };
}

module.exports = { createScheduler };
