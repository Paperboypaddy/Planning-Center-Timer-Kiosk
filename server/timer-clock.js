'use strict';

// An absolute deadline is part of the remote protocol and the saved format.
// Translate interval anchors into the new wall clock after a correction. Leave
// published deadlines, historical event times and frozen countdowns alone.
function shiftItem(fields, delta) {
  if (!fields) return fields;
  if (fields.schedule) {
    // Following the published times, only the item we joined counts time.
    return Number.isFinite(fields.itemRunStartedAt)
      ? { ...fields, itemRunStartedAt: fields.itemRunStartedAt + delta } : fields;
  }
  if (fields.deadline == null) return fields;
  const next = { ...fields };
  if (fields.timingMode !== 'schedule') next.deadline += delta;
  if (Number.isFinite(fields.itemRunStartedAt)) next.itemRunStartedAt += delta;
  return next;
}

function shiftTimer(state, delta) {
  let next = shiftItem(state, delta);
  if (next.deadline !== state.deadline && Number.isFinite(state.automation?.at)) {
    next.automation = { ...state.automation, at: state.automation.at + delta };
  }
  const undo = state.undo;
  // Interrupted items resume from the time left at interruption. Shifting
  // only their deadline would change that frozen interval.
  if (undo && undo.interruptedAt == null) {
    const fields = shiftItem(undo.fields, delta);
    if (fields !== undo.fields) next = { ...next, undo: { ...undo, fields } };
  }
  // A pause may still have a running undo point. Move its checkpoint with
  // it so another restart cannot apply the same correction twice.
  if (next !== state && !state.schedule && state.run) {
    next.run = { ...state.run, checkpointAt: state.run.checkpointAt + delta };
  }
  return next;
}

// Keep one reference offset so gradual corrections accumulate. Ignore small
// differences in clock granularity, especially on Windows. An ordinary sleep
// advances both clocks by the same amount, even without any intervening polls.
function playbackClock(elapsedMs) {
  let offset = Date.now() - elapsedMs();
  return function sample() {
    const ticks = elapsedMs();
    const now = Date.now();
    const delta = now - ticks - offset;
    if (Math.abs(delta) < 100) return { now, ticks, delta: 0 };
    offset += delta;
    return { now, ticks, delta };
  };
}

module.exports = { playbackClock, shiftTimer };
