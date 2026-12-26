'use strict';

// Times come from timer.scheduled(), including pre-service offsets and exclusions.
// Only the last timed item can go into overtime when following the clock.
function automatic(view, cues, first, last) {
  let final = view.items.length - 1;
  while (final >= 0 && !view.items[final].seconds) final--;
  const slots = new Map();
  for (let i = Math.max(0, first); i <= last; i++) {
    const item = view.items[i];
    if (item.id && item.seconds > 0) slots.set(item.id, i);
  }
  const events = [];
  for (const cue of cues) {
    const i = slots.get(cue.itemId);
    if (i === undefined) continue;
    const start = view.starts[i];
    const end = start + view.items[i].seconds * 1000;
    if (cue.when === 'start') events.push({ cue, at: start });
    if (cue.when === 'overtime' && i === final) events.push({ cue, at: end });
    if (cue.when === 'remaining') {
      const at = end - cue.seconds * 1000;
      if (at >= start) events.push({ cue, at });
    }
  }
  return events;
}

// A manually advanced timer has no predictable start for any later item,
// even with End item on time selected.
function manual(view, cues, starting = false) {
  const id = view.items[view.index]?.id;
  if (!id) return [];
  const events = [];
  for (const cue of cues) {
    if (cue.itemId !== id) continue;
    if (cue.when === 'start' && starting) events.push({ cue, at: view.now });
    if (cue.when === 'remaining') events.push({ cue, at: view.deadline - cue.seconds * 1000 });
    if (cue.when === 'overtime') events.push({ cue, at: view.deadline });
  }
  return events;
}

// The caller supplies enabled cues that haven't already run. Consume the
// interval (before.now, after.now] on a tick, then check each command at its
// commit time. Never replay the state restored by an undo or backward jump.
function due(before, after, cues, action = 'tick') {
  if (!before || !after?.items || !after.run?.id || before.run?.id !== after.run.id ||
      action === 'undo' || action === 'load') return [];
  const now = after.now;
  if (before.hold || after.hold) {
    const when = !before.hold && action === 'hold' ? 'hold' :
      !after.hold && action === 'releaseHold' ? 'release' : null;
    const id = after.items[after.index]?.id;
    return id && when ? cues.filter(cue => cue.itemId === id && cue.when === when)
      .map(cue => ({ cue, at: now, missed: false })) : [];
  }
  if (!Number.isFinite(after.deadline)) return [];

  let events;
  let edited = false;
  if (after.schedule) {
    // Joining a schedule looks at the current item only. On a clock tick
    // include items crossed entirely while the kiosk was asleep.
    const joining = before.schedule !== after.schedule;
    if (joining && action !== 'schedule') return [];
    events = automatic(after, cues, joining ? after.index : before.index, after.index)
      .filter(({ at }) => at <= now && (joining || at > before.now));
  } else {
    const jumping = action === 'jump';
    if (jumping && after.index <= before.index) return [];
    // Changing service time can exclude the current item. Never compare
    // one item's remaining time to the deadline of its replacement.
    if (action === 'timingMode' &&
        before.items[before.index]?.id !== after.items[after.index]?.id) return [];
    const starting = jumping || (action === 'start' && !after.itemElapsedMs);
    edited = before.deadline != null && before.deadline !== after.deadline;
    events = manual(after, cues, starting).filter(({ at }) => {
      if (at > now) return false;
      if (starting || before.deadline == null) return at === now;
      const threshold = after.deadline - at;
      return before.deadline - before.now > threshold;
    });
  }
  // An edit that shortens the countdown crosses thresholds in order at
  // the edit, even if the new deadline moved back by many seconds.
  return events.sort((a, b) => a.at - b.at)
    .map(({ cue, at }) => ({ cue, at: edited ? now : at, missed: !edited && now - at > 2000 }));
}

function nextCue(view, cues) {
  if (!view?.items || view.hold || !Number.isFinite(view.deadline)) return null;
  const events = view.schedule
    ? automatic(view, cues, view.index, view.items.length - 1)
    : manual(view, cues);
  let next = null;
  for (const event of events) {
    if (event.at > view.now && (!next || event.at < next.at)) next = event;
  }
  return next;
}

module.exports = { due, nextCue };
