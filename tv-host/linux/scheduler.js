'use strict';

const { parseCron } = require('./cron');

const CACHE = 5 * 60 * 1000;
const HORIZON = 7 * 24 * 3600 * 1000;

// The app calls tick() at least once a minute. It turns the TV on before the
// next service or rehearsal and restarts the computer on schedule. A failure
// never stops the timer.
function createScheduler({ config, saveServices, pco, powerOn, credential, reboot, now = Date.now, cache = CACHE }) {
  const poweredFor = new Set(); // Successful starts still inside their wake window.
  let rebootedAt = null; // The minute we last restarted in.
  // The host replaces a service object when the plan changes. Removed plans
  // can be collected, and a new import gets a fresh lookup on its first tick.
  const schedules = new WeakMap();

  async function checkReboot() {
    const { cron } = config().reboot;
    const time = now(), minute = Math.floor(time / 60000);
    if (!cron || rebootedAt === minute || !parseCron(cron)?.(new Date(time))) return;
    rebootedAt = minute;
    await reboot();
  }

  async function refresh(service, apiKey) {
    const age = now() - schedules.get(service)?.at;
    if (age >= 0 && age < cache) return;
    const known = schedules.get(service)?.starts || [];
    let starts = [];
    try {
      if (!service.serviceTypeId) {
        const type = await pco.resolveServiceTypeId(service.serviceId, { apiKey });
        if (!type || !config().services.includes(service)) return;
        const resolved = { ...service, serviceTypeId: type };
        saveServices(config().services.map(item => item === service ? resolved : item));
        service = resolved;
      }
      const times = await pco.listPlanTimes(service.serviceId, service.serviceTypeId, { apiKey });
      const time = now();
      for (const { timeType, startsAt } of times) {
        const start = Date.parse(startsAt);
        if (['service', 'rehearsal'].includes(timeType) && start >= time - 60000 && start < time + HORIZON) starts.push(start);
      }
    } catch { starts = known; /* One unreadable plan must not hide the others, or a start already known. */ }
    finally { schedules.set(service, { at: now(), starts }); }
  }

  async function checkPower() {
    if (!config().tv.autoOn) return;
    const apiKey = await credential();
    if (!apiKey) return;
    for (const service of config().services) await refresh(service, apiKey);

    // Plans and settings can change while Planning Center is answering. Pick
    // the next start on every tick, allowing one late minute for a zero lead.
    const { tv, services } = config();
    if (!tv.autoOn) return;
    const time = now();
    for (const done of poweredFor) if (done < time - 60000) poweredFor.delete(done);
    let start = Infinity;
    for (const service of services) {
      for (const candidate of schedules.get(service)?.starts || []) {
        if (poweredFor.has(candidate)) continue;
        if (candidate >= time - 60000 && candidate < start) start = candidate;
      }
    }
    if (start === Infinity || time < start - tv.leadMinutes * 60000) return;
    if ((await powerOn()).ok) poweredFor.add(start);
  }

  let checkingPower = false;
  return { async tick() {
    // A slow plan lookup must not block the next minute's local schedule.
    try { await checkReboot(); } catch { /* TV power is independent. */ }
    if (checkingPower) return;
    checkingPower = true;
    try { await checkPower(); } catch { /* Tried again next time. */ }
    finally { checkingPower = false; }
  } };
}

module.exports = { createScheduler };
