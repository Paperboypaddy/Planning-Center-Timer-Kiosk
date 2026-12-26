'use strict';

const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const validMs = value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
const nonnegative = value => validMs(value) && value >= 0;
const validId = id => typeof id === 'string' ? id.trim().length > 0 : Number.isSafeInteger(id);
const hasTotals = entry => nonnegative(entry?.plannedSeconds) && nonnegative(entry.actualMs);
const validItems = items => Array.isArray(items) && items.length > 0 && items.every(item =>
  typeof item?.title === 'string' && nonnegative(item.seconds) && validMs(item.seconds * 1000) &&
  (item.excluded == null || Array.isArray(item.excluded)));

// Drop invalid optional fields that would prevent typed native clients
// from decoding an otherwise usable snapshot.
function preferences(fields) {
  if (!Number.isInteger(fields.warning) || fields.warning < 0 || fields.warning > 3600) delete fields.warning;
  if (typeof fields.showNext !== 'boolean') delete fields.showNext;
  if (!['duration', 'schedule'].includes(fields.preferredTimingMode)) delete fields.preferredTimingMode;
}

// Validate both the current selection and the one an undo would put back on
// screen. Never guess an item from a title, which can occur more than once.
function playback(fields, planClock) {
  if (!isRecord(fields)) return false;
  preferences(fields);
  if (typeof fields.name !== 'string') delete fields.name;
  if (fields.hold && !isRecord(fields.hold)) fields.hold = {};
  if (fields.deadline != null && !validMs(fields.remaining)) delete fields.remaining;
  if (fields.timingMode !== 'schedule' && fields.starts != null) delete fields.starts;
  const { order, itemSlots, index } = fields;
  if (order != null && !validItems(order)) return false;
  fields.times = Array.isArray(fields.times) ? fields.times.filter(time =>
    validId(time?.id) && typeof time.startsAt === 'string' && Number.isFinite(Date.parse(time.startsAt))) : [];
  if (fields.cue && typeof fields.cue.text !== 'string') delete fields.cue;

  if (fields.schedule && !fields.hold) {
    // Automatic playback only needs the original order and published start.
    const clock = planClock(fields, fields.schedule);
    if (!clock) return false;
    fields.planTimeId = fields.schedule;
    Object.assign(fields, clock);
    // Without a reliable join time, use the published start of the active item.
    if (!nonnegative(fields.itemElapsedMs) || !validMs(fields.itemRunStartedAt)) {
      delete fields.joinedIndex;
      delete fields.itemElapsedMs;
      delete fields.itemRunStartedAt;
    }
    return true;
  }

  if (itemSlots != null) {
    if (!order || !Array.isArray(itemSlots) || !itemSlots.length ||
        !itemSlots.every((slot, i) => Number.isInteger(slot) && order[slot] &&
          (!i || slot > itemSlots[i - 1]))) return false;
    // A damaged copy of the selected items can be rebuilt from the plan.
    fields.items = itemSlots.map(slot => order[slot]);
  }
  if (!validItems(fields.items) || !Number.isInteger(index) || index < -1 || index >= fields.items.length) return false;
  if (fields.hold) {
    fields.schedule = null;
    fields.deadline = null;
  }
  if (fields.deadline == null) fields.itemRunStartedAt = null;
  // A broken elapsed marker would turn pauses and mode switches into NaN.
  // Fall back to the deadline or frozen time just as older timers do.
  if (!nonnegative(fields.itemElapsedMs) || (fields.deadline != null && !validMs(fields.itemRunStartedAt))) {
    delete fields.itemElapsedMs;
    delete fields.itemRunStartedAt;
  }
  if (!fields.times.some(time => time.id === fields.planTimeId)) delete fields.planTimeId;
  if (fields.timingMode === 'schedule') {
    const clock = planClock(fields, fields.planTimeId);
    // Keep a manual countdown, but never silently anchor it to another service.
    if (!clock) fields.timingMode = 'duration';
    fields.starts = clock?.starts ?? null;
  }
  return fields.deadline == null ? validMs(fields.remaining) : validMs(fields.deadline);
}

function validRun({ run, id, order, items }) {
  const plan = order || items;
  return validId(run?.id) && run.serviceId === id && validMs(run.checkpointAt) &&
    Array.isArray(run.items) && run.items.length === plan.length &&
    run.items.every((item, i) => hasTotals(item) && item.title === plan[i].title &&
      item.plannedSeconds === plan[i].seconds);
}

function validUndo(state, planClock) {
  const { action, fields, interruptedAt, playedMs } = state.undo;
  if (state.hold || typeof action !== 'string' || !playback(fields, planClock) || fields.hold) return false;
  // Undo reuses the current run. The selection can change with service time,
  // but the original plan and its item positions must still match.
  if (fields.id !== state.id || fields.planHash !== state.planHash ||
      JSON.stringify(fields.order || fields.items) !== JSON.stringify(state.order || state.items)) return false;
  if (interruptedAt != null && (!validMs(interruptedAt) || fields.schedule || fields.deadline == null)) return false;
  const { automatic } = state.undo;
  if (automatic != null && (!fields.schedule || !Number.isInteger(automatic.index) ||
      automatic.index < -1 || automatic.index >= fields.items.length || !nonnegative(automatic.elapsed))) return false;
  if (playedMs == null) return true;
  const slot = fields.itemSlots?.[fields.index] ?? fields.index;
  return interruptedAt != null && nonnegative(playedMs) && playedMs <= state.run?.items[slot]?.actualMs;
}

function validAutomation(ledger) {
  return isRecord(ledger) && validMs(ledger.at) &&
    Array.isArray(ledger.used) && ledger.used.every(key => typeof key === 'string') &&
    Array.isArray(ledger.recent) && ledger.recent.every(record =>
      validMs(record?.at) && isRecord(record.cue) && ['sent', 'failed', 'missed'].includes(record.status));
}

// The native adapters only allow the committed file and its temporary
// replacement. A leftover temporary write was never acknowledged. Do not
// promote it or write anything back just because the kiosk was restarted.
module.exports = function restoreTimer(text, planClock) {
  let state;
  try { state = JSON.parse(text); }
  catch { return {}; }
  if (!isRecord(state)) return {};

  const events = Array.isArray(state.events) ? state.events.filter(event => typeof event?.action === 'string') : [];
  const history = Array.isArray(state.history) ? state.history.filter(hasTotals) : [];
  if (typeof state.revision !== 'string' || !state.revision) delete state.revision;
  if (state.items == null && !state.order && !state.schedule && !state.hold) {
    preferences(state);
    const idle = { events, history };
    for (const key of ['revision', 'preferredTimingMode', 'warning', 'showNext']) {
      if (state[key] != null) idle[key] = state[key];
    }
    return idle;
  }
  // Before service history, neither a checkpoint nor item positions existed.
  // Check before playback reconstructs positions for automatic schedules.
  const legacy = state.run === undefined && state.itemSlots === undefined;
  // Discard the old revision along with an unusable selection. A delayed
  // command for that selection must not apply to the recovered idle kiosk.
  if (!playback(state, planClock)) return { events, history };
  // Reserve undefined for migration. A damaged checkpoint is recoverable
  // in memory, but booting the kiosk should never overwrite the source.
  if (!legacy && !validRun(state)) state.run = null;
  // Never resume automatic output without a usable record of prior sends.
  if (!state.run || !validAutomation(state.automation)) delete state.automation;
  if (state.undo && !validUndo(state, planClock)) delete state.undo;
  return { ...state, events, history };
};
