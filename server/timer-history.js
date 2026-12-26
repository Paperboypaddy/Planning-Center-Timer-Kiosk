'use strict';

const crypto = require('node:crypto');
const MAX_EVENTS = 250;
const MAX_RUNS = 100;

function fingerprint(items, times) {
  return crypto.createHash('sha256').update(JSON.stringify({ items, times })).digest('hex');
}

function planSlots(state, scheduleId) {
  const order = state.order || state.items || [];
  const slots = [];
  order.forEach((item, index) => {
    if (!scheduleId || !item.excluded?.includes(scheduleId)) slots.push({ item, index });
  });
  return slots;
}

// Early timers kept the filtered items after manual takeover, but did not
// store their positions. Match the whole saved list, including exclusions:
// two service times can have different readings with the same title.
function legacySelection(state) {
  if (state.schedule || state.itemSlots || !state.order || state.items.length >= state.order.length) return null;
  const saved = JSON.stringify(state.items);
  const times = new Set([state.planTimeId, ...(state.times || []).map(time => time.id)]);
  for (const planTimeId of times) {
    const slots = planSlots(state, planTimeId);
    if (slots.length === state.items.length && JSON.stringify(slots.map(({ item }) => item)) === saved) {
      return { planTimeId, itemSlots: slots.map(({ index }) => index) };
    }
  }
  return null;
}

function makeRun(state, now, partial = false) {
  return {
    id: crypto.randomUUID(), serviceId: state.id, name: state.name,
    openedAt: now, startedAt: null, checkpointAt: now, partial,
    items: (state.order || state.items || []).map(item => ({ title: item.title, plannedSeconds: item.seconds || 0, actualMs: 0 })),
  };
}

function accrue(run, state, now, scheduled) {
  if (!run) return null;
  // Automatic playback follows absolute slots. Avoid counting those twice
  // during a clock correction. Manual playback can resume from any time.
  const from = run.checkpointAt;
  if (state.schedule && now < from) return run;
  // Checkpoints are immutable. A paused checkpoint can share the whole array,
  // and a running one usually needs to replace just one item.
  const next = { ...run, checkpointAt: now };
  if (now <= from || state.hold || !state.items) return next;
  const add = (index, start, end) => {
    if (end <= start || index < 0 || !next.items[index]) return;
    if (next.items === run.items) next.items = run.items.slice();
    const item = next.items[index];
    next.items[index] = { ...item, actualMs: item.actualMs + (end - start) };
    if (next.startedAt == null || start < next.startedAt) next.startedAt = start;
  };
  if (state.schedule) {
    // Walk back from the active item only as far as the last checkpoint.
    // A saved schedule without a usable clock has no reliable current index,
    // so match its saved starts against all the included slots as before.
    const view = scheduled(state, now);
    const clock = view !== state && view.itemSlots;
    const indices = clock || planSlots(state, state.schedule).map(slot => slot.index);
    const order = state.order || state.items;
    let end = now;
    for (let slot = clock ? view.index : indices.length - 1; slot >= 0; slot--) {
      const index = indices[slot];
      const start = view.starts?.[slot];
      if (!(order[index].seconds > 0) || !Number.isFinite(start)) continue;
      add(index, Math.max(from, start), end);
      if (clock && start <= from) break;
      end = Math.min(now, start);
    }
  } else if (state.deadline != null) {
    const index = state.itemSlots?.[state.index] ?? state.index;
    add(index, from, now);
  }
  return next;
}

function report(run, state, now, reason = null) {
  if (!run) return null;
  // A newly loaded manual order includes every row. Its suggested time is
  // only a reference until the operator chooses a filtered order. Automatic
  // playback, on the other hand, derives its rows from the selected time.
  const slots = !state.schedule && state.itemSlots ? new Set(state.itemSlots) : null;
  const time = state.schedule || state.planTimeId;
  let actualMs = 0, plannedSeconds = 0;
  const items = run.items.map((item, index) => {
    const excluded = slots ? !slots.has(index) : time && state.order?.[index]?.excluded?.includes(time);
    const seconds = excluded ? 0 : item.plannedSeconds;
    actualMs += item.actualMs;
    plannedSeconds += seconds;
    return { ...item, plannedSeconds: seconds };
  });
  return { id: run.id, serviceId: run.serviceId, name: run.name,
    openedAt: run.openedAt, startedAt: run.startedAt, endedAt: reason ? now : null,
    updatedAt: now, reason, partial: !!run.partial, planTimeId: state.planTimeId || null,
    plannedSeconds, actualMs, varianceMs: actualMs - plannedSeconds * 1000, items };
}

function appendEvent(events, action, actor, now, state, detail = {}) {
  const event = { id: crypto.randomUUID(), action, at: now,
    actor: { username: actor?.username || 'Local kiosk', role: actor?.role || 'admin', ...(actor?.local === true && { local: true }) },
    runId: state.run?.id || null, serviceId: state.id || null, itemIndex: state.index ?? null, ...detail };
  const next = (events || []).slice(1 - MAX_EVENTS);
  next.push(event);
  return next;
}

function summarize(history) {
  let plannedSeconds = 0, actualMs = 0;
  for (const run of history) {
    plannedSeconds += run.plannedSeconds;
    actualMs += run.actualMs;
  }
  return { count: history.length, plannedSeconds, actualMs, varianceMs: actualMs - plannedSeconds * 1000 };
}

module.exports = { fingerprint, planSlots, legacySelection, makeRun, accrue, report, appendEvent, summarize, MAX_RUNS };
