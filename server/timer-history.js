'use strict';

const crypto = require('node:crypto');
const MAX_EVENTS = 250;
const MAX_RUNS = 100;

function fingerprint(items, times) {
  return crypto.createHash('sha256').update(JSON.stringify({ items, times })).digest('hex');
}

function planSlots(state, scheduleId) {
  const order = state.order || state.items || [];
  return order.map((item, index) => ({ item, index }))
    .filter(({ item }) => !scheduleId || !item.excluded?.includes(scheduleId));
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
  const from = Math.min(now, run.checkpointAt);
  const next = { ...run, checkpointAt: now, items: run.items.map(item => ({ ...item })) };
  if (now === from || state.hold || !state.items) return next;
  const add = (index, start, end) => {
    if (index < 0 || !next.items[index] || end <= start) return;
    next.items[index].actualMs += end - start;
    if (next.startedAt == null || start < next.startedAt) next.startedAt = start;
  };
  if (state.schedule) {
    const view = scheduled(state, now);
    const slots = planSlots(state, state.schedule);
    const timed = slots.map(({ item, index }, slot) => ({ item, index, start: view.starts?.[slot] }))
      .filter(entry => entry.item.seconds > 0 && Number.isFinite(entry.start));
    timed.forEach((entry, i) => add(entry.index, Math.max(from, entry.start),
      Math.min(now, timed[i + 1]?.start ?? now)));
  } else if (state.deadline != null) {
    const index = state.itemSlots?.[state.index] ?? state.index;
    add(index, from, now);
  }
  return next;
}

function report(run, state, now, reason = null) {
  if (!run) return null;
  const excluded = new Set((state.planTimeId ? (state.order || []).map((item, i) =>
    item.excluded?.includes(state.planTimeId) ? i : -1) : []).filter(i => i >= 0));
  const items = run.items.map((item, index) => ({ ...item, plannedSeconds: excluded.has(index) ? 0 : item.plannedSeconds }));
  const actualMs = items.reduce((sum, item) => sum + item.actualMs, 0);
  const plannedSeconds = items.reduce((sum, item) => sum + item.plannedSeconds, 0);
  return { id: run.id, serviceId: run.serviceId, name: run.name,
    openedAt: run.openedAt, startedAt: run.startedAt, endedAt: reason ? now : null,
    updatedAt: now, reason, partial: !!run.partial, planTimeId: state.planTimeId || null,
    plannedSeconds, actualMs, varianceMs: actualMs - plannedSeconds * 1000, items };
}

function appendEvent(events, action, actor, now, state, detail = {}) {
  const event = { id: crypto.randomUUID(), action, at: now,
    actor: { username: actor?.username || 'Local kiosk', role: actor?.role || 'admin' },
    runId: state.run?.id || null, serviceId: state.id || null, itemIndex: state.index ?? null, ...detail };
  return [...(events || []), event].slice(-MAX_EVENTS);
}

function summarize(history) {
  const total = history.reduce((result, run) => ({
    count: result.count + 1,
    plannedSeconds: result.plannedSeconds + run.plannedSeconds,
    actualMs: result.actualMs + run.actualMs,
  }), { count: 0, plannedSeconds: 0, actualMs: 0 });
  return { ...total, varianceMs: total.actualMs - total.plannedSeconds * 1000 };
}

module.exports = { fingerprint, planSlots, makeRun, accrue, report, appendEvent, summarize, MAX_RUNS };
