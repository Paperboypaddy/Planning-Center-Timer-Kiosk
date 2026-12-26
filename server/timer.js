'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const pco = require('./pco');
const { mountCues } = require('./cue-controller');
const journal = require('./timer-history');
const { playbackClock, shiftTimer } = require('./timer-clock');

// The published start anchors the first in-service item.
function planClock(state, timeId) {
  const time = state.times?.find(t => t.id === timeId);
  if (!time || !Array.isArray(state.order) || !Number.isFinite(Date.parse(time.startsAt))) return null;
  const slots = journal.planSlots(state, time.id);
  const items = slots.map(({ item }) => item);
  if (!items.some(item => item.seconds > 0)) return null;
  const pre = items.reduce((sum, item) => sum + (item.pre ? item.seconds : 0), 0);
  let cursor = Date.parse(time.startsAt) - pre * 1000;
  const starts = items.map(item => {
    const start = cursor;
    cursor += item.seconds * 1000;
    return start;
  });
  return { items, itemSlots: slots.map(({ index }) => index), starts };
}

const withoutIds = items => items.map(({ id, excluded, ...item }) => ({ ...item, ...(excluded && { excluded: [...excluded].sort() }) }));

// Automatic following remains available independently of manually advancing
// with planned item deadlines.
function scheduled(state, now, clock = state.schedule && planClock(state, state.schedule)) {
  if (!state.schedule) {
    // The saved remaining time is frozen only while paused or on hold.
    return state.deadline == null ? state : { ...state, remaining: state.deadline - now };
  }
  if (!clock) return state;
  const { items, starts } = clock;
  // Durations are nonnegative. Search for the last start at or before
  // now, including ties, then skip any trailing untimed rows.
  let lo = 0, hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= now) lo = mid + 1;
    else hi = mid;
  }
  let index = lo - 1;
  while (index >= 0 && !items[index].seconds) index--;
  const deadline = index < 0 ? starts[0] : starts[index] + items[index].seconds * 1000;
  return { ...state, ...clock, timingMode: 'schedule', index, deadline, remaining: deadline - now };
}

function itemDuration(state, index = state.index) {
  return (state.items?.[index]?.seconds || 0) * 1000;
}

function plannedDeadline(state, index = state.index) {
  const clock = planClock(state, state.planTimeId);
  if (!clock) return null;
  if (index < 0) return clock.starts[0];
  const slot = state.itemSlots?.[index] ?? index;
  const at = clock.itemSlots.indexOf(slot);
  return at < 0 ? null : clock.starts[at] + itemDuration(clock, at);
}

function elapsedItem(state, now) {
  if (state.schedule) {
    if (state.index < 0) return 0;
    // Only the item we joined can have started before we were following.
    // Later transitions run from the published starts, even with no polls.
    if (state.index !== state.joinedIndex) return Math.max(0, now - state.starts[state.index]);
  }
  if (Number.isFinite(state.itemElapsedMs)) {
    return state.itemElapsedMs + (state.itemRunStartedAt == null ? 0 : Math.max(0, now - state.itemRunStartedAt));
  }
  // Older saved timers have no explicit elapsed marker.
  const remaining = state.deadline == null ? state.remaining : state.deadline - now;
  return Math.max(0, itemDuration(state) - (remaining || 0));
}

function itemCountdown(state, index, now) {
  const deadline = state.timingMode === 'schedule' ? plannedDeadline(state, index) : null;
  return deadline == null ? itemDuration(state, index) : deadline - now;
}

function changeTimingMode(state, mode, timeId, now) {
  if (mode !== 'duration' && mode !== 'schedule') return null;
  if (mode === 'schedule' && !timeId && !state.planTimeId) return null;
  const clock = mode === 'schedule' ? planClock(state, timeId || state.planTimeId) : null;
  if (mode === 'schedule' && !clock) return null;
  const slot = state.itemSlots?.[state.index] ?? state.index;
  const next = { ...state, timingMode: mode, preferredTimingMode: mode,
    schedule: null, starts: null };
  // Only an active, schedule-aligned item needs a new duration. Preserve
  // manual overrides and the countdown before the first item.
  if (mode === 'duration' && (state.timingMode !== 'schedule' || state.index < 0)) return next;
  if (clock) {
    next.items = clock.items;
    next.itemSlots = clock.itemSlots;
    next.planTimeId = timeId || state.planTimeId;
    next.starts = clock.starts;
    // Selecting the same deadline must not unfreeze a paused countdown.
    if (state.timingMode === 'schedule' && state.deadline == null && state.planTimeId === next.planTimeId) return next;
    next.index = clock.itemSlots.indexOf(slot);
    if (slot >= 0 && next.index < 0) {
      const following = clock.itemSlots.findIndex(index => index > slot);
      next.index = following >= 0 ? following : next.items.length - 1;
    }
  }
  const sameItem = (next.itemSlots?.[next.index] ?? next.index) === slot;
  const elapsed = sameItem ? elapsedItem(state, now) : 0;
  next.itemElapsedMs = elapsed;
  next.itemRunStartedAt = state.deadline == null ? null : now;
  const remaining = mode === 'schedule'
    ? itemCountdown(next, next.index, now)
    : itemDuration(next) - elapsed;
  next.remaining = remaining;
  next.deadline = state.deadline == null ? null : now + remaining;
  return next;
}

function transition(state, { action, index, seconds, showNext, timeId, mode }, now) {
  const remaining = state.deadline == null ? state.remaining : state.deadline - now;
  switch (action) {
    case 'start':
      if (state.deadline == null) {
        const anchor = state.timingMode === 'schedule' ? plannedDeadline(state) : null;
        return { deadline: anchor ?? now + remaining, itemElapsedMs: elapsedItem(state, now), itemRunStartedAt: now };
      }
      break;
    case 'pause':
      return { remaining, deadline: null, itemElapsedMs: elapsedItem(state, now), itemRunStartedAt: null };
    case 'jump':
      if (Number.isInteger(index) && state.items[index]) {
        const duration = itemCountdown(state, index, now);
        return { index, remaining: duration, deadline: state.deadline == null ? null : now + duration,
          itemElapsedMs: 0, itemRunStartedAt: state.deadline == null ? null : now };
      }
      break;
    case 'reset':
      if (state.index < 0) break;
      return { remaining: itemCountdown(state, state.index, now), deadline: null, itemElapsedMs: 0, itemRunStartedAt: null };
    case 'adjust':
      if (state.timingMode === 'schedule') break;
      if (Number.isInteger(seconds) && seconds !== 0 && Math.abs(seconds) <= 86400) {
        const next = remaining + seconds * 1000;
        if (Math.abs(next) > 86400000) break;
        return state.deadline == null ? { remaining: next } : { deadline: state.deadline + seconds * 1000 };
      }
      break;
    case 'duration':
      if (state.timingMode === 'schedule') break;
      if (state.index >= 0 && Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400) {
        return { remaining: seconds * 1000, deadline: state.deadline == null ? null : now + seconds * 1000 };
      }
      break;
    case 'settings':
      if (Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600 && typeof showNext === 'boolean') {
        return { warning: seconds, showNext };
      }
      break;
    case 'timingMode':
      return changeTimingMode(state, mode, timeId, now);
    case 'schedule':
      if (!timeId || !planClock(state, timeId)) break;
      return { schedule: timeId, planTimeId: timeId, timingMode: 'schedule', preferredTimingMode: 'schedule' };
  }
  return null;
}

function defaultTime(times, now, order = []) {
  // Count each row and each exclusion once, even for plans repeated many
  // times. Post-service items are playable but don't extend the service.
  const totals = { pre: 0, service: 0, post: 0 };
  const excluded = new Map();
  for (const item of order) {
    const part = item.pre ? 'pre' : item.post ? 'post' : 'service';
    const length = (item.seconds || 0) * 1000;
    totals[part] += length;
    if (!item.excluded?.length) continue;
    for (const id of new Set(item.excluded)) {
      if (!excluded.has(id)) excluded.set(id, { pre: 0, service: 0, post: 0 });
      excluded.get(id)[part] += length;
    }
  }
  let ongoing, warmup, nearest;
  let distance = Infinity;
  // readPlan sorts by absolute start, including offsets on clock-change days.
  for (const time of times) {
    const start = Date.parse(time.startsAt);
    if (!time.id || !Number.isFinite(start)) continue;
    const skip = excluded.get(time.id);
    const pre = totals.pre - (skip?.pre || 0);
    const service = totals.service - (skip?.service || 0);
    if (!pre && !service && totals.post === (skip?.post || 0)) continue;
    if (start <= now && now < start + service) ongoing = time.id;
    if (start - pre <= now && now < start && !warmup) warmup = time.id;
    if (Math.abs(start - now) < distance) {
      distance = Math.abs(start - now);
      nearest = time.id;
    }
  }
  return ongoing || warmup || nearest || null;
}

function forecast(state, view) {
  const time = state.times?.find(t => t.id === (state.planTimeId || state.schedule));
  if (!time) return null;
  const expectedStartAt = Date.parse(time.startsAt);
  if (!Number.isFinite(expectedStartAt)) return null;
  const slots = journal.planSlots(state, time.id);
  const expectedFinishAt = expectedStartAt + slots.reduce((sum, { item }) => sum + (item.pre || item.post ? 0 : item.seconds * 1000), 0);
  const future = view.items?.slice(Math.max(0, view.index + 1)).reduce((sum, item) => sum + (item.post ? 0 : (item.seconds || 0) * 1000), 0) || 0;
  return { index: view.index, timeId: time.id, expectedStartAt, expectedFinishAt, future };
}

function variance(state, now, view = scheduled(state, now), estimate = forecast(state, view)) {
  if (!estimate) return null;
  const { timeId, expectedStartAt, expectedFinishAt, future } = estimate;
  // A manual, paused deadline is the one Start will use. The frozen display
  // is not the amount of time the operator will get after resuming.
  const deadline = view.deadline ?? (view.timingMode === 'schedule' ? plannedDeadline(view) : null);
  const remaining = deadline == null ? view.remaining : deadline - now;
  // Once automatic playback reaches walk-out music the service has already
  // finished on the scheduled boundary, even if the music itself runs over.
  const predictedFinishAt = view.items?.[view.index]?.post
    ? (view.schedule ? expectedFinishAt : view.serviceEndedAt ?? Math.max(expectedFinishAt, now))
    : now + Math.max(0, remaining || 0) + future;
  return { timeId, expectedStartAt, expectedFinishAt, predictedFinishAt,
    varianceMs: predictedFinishAt - expectedFinishAt, estimated: !view.schedule && view.serviceEndedAt == null, paused: view.deadline == null };
}

function timerFields(state) {
  const { events, history, run, undo, revision, automation, ...fields } = state;
  return fields;
}

function undoPoint(state, view, next, action, now) {
  const point = { action, fields: timerFields(state) };
  if (view.schedule && !next.schedule) {
    point.automatic = { index: view.index, elapsed: elapsedItem(view, now) };
  }
  // A cue or settings change leaves playback running. A pause, reset or
  // departure from a manually controlled item stops spending its time.
  const slot = timer => timer.itemSlots?.[timer.index] ?? timer.index;
  if (!state.schedule && state.deadline != null &&
      (next.deadline == null || next.schedule || slot(state) !== slot(next))) {
    point.interruptedAt = now;
    // Automatic follow can keep playing this same item before advancing.
    if (next.schedule) point.playedMs = next.run.items[slot(state)]?.actualMs;
  }
  return point;
}

// How long after a restart the clock may still be waiting for a time server.
const SLOW_CLOCK = 10 * 60 * 1000;

class PlanError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// `connected` reports whether any screen is currently showing this timer.
module.exports = function mountTimer(app, { configPath, findService, pcoApiKey, connectionVersion, connected, activate, output, control, elapsedMs = Date.now }) {
  const file = configPath && configPath + '.timer.json';
  let retryAt = null;
  let clock, estimate;
  let state = { revision: randomUUID(), events: [], history: [] };
  let saved;
  try {
    if (file && fs.existsSync(file)) saved = fs.readFileSync(file, 'utf8');
  } catch {
    // An unreadable timer must not stop the kiosk. Leave the file alone.
  }
  if (saved != null) {
    const restoreTimer = require('./timer-restore');
    state = { ...state, ...restoreTimer(saved, planClock) };
    if (state.items) {
      const now = Date.now();
      if (!state.planTimeId) state.planTimeId = state.schedule || defaultTime(state.times || [], now, state.order || state.items);
      const legacy = state.run === undefined;
      Object.assign(state, journal.legacySelection(state));
      // A timer saved before history was introduced may keep running across
      // several restarts without a command to persist its first checkpoint.
      if (!state.run) {
        state.run = journal.makeRun(state, now, true);
        try { if (legacy) persist(state); }
        catch {
          // Keep displaying the old countdown if storage is temporarily
          // unavailable. The next command saves this run along with its changes.
        }
      }
    }
  }

  // Keep only this kiosk's current revision. A schedule can advance or
  // rewind without a command, so always look up the index and read the
  // clock again. Only the static part of the forecast depends on the index.
  function currentView(now) {
    if (!state.schedule) return scheduled(state, now);
    if (clock === undefined) clock = planClock(state, state.schedule);
    return scheduled(state, now, clock);
  }
  // A process restart loses our elapsed-time reference. Count downtime by
  // the wall clock, but never give time back before the last saved command.
  const sampleClock = playbackClock(elapsedMs);
  const boot = Date.now();
  // A computer without a clock battery starts behind until it reaches a time
  // server. That first correction shows how long the kiosk was really off, so
  // it applies to the saved times, not to those adjusted for the slow clock.
  let restored = state.items && { state, until: elapsedMs() + SLOW_CLOCK };
  if (!state.schedule && state.run?.checkpointAt > boot) {
    const corrected = shiftTimer(state, boot - state.run.checkpointAt);
    if (corrected !== state) {
      state = corrected;
      retryAt = 0; // Persist on the first sample, even if no command follows.
    }
  }

  const cues = output && mountCues(app, { ...output, read: () => state, persist, scheduled, sampleTime, elapsedMs });
  function persist(next) {
    if (file) {
      fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    }
    retryAt = null;
    if (state.revision !== next.revision) clock = estimate = undefined;
    state = next;
  }
  function save(next, now) {
    // Closing a run clears its playback and cue, but the screen settings
    // belong to the kiosk and carry over just as they do on direct reload.
    if (!next.items) {
      next.warning = state.warning;
      next.showNext = state.showNext;
    }
    // A manual takeover may follow a scheduled checkpoint still in the
    // future after a clock correction. Start the new segment immediately.
    if (!next.schedule && next.run?.checkpointAt > now) next.run = { ...next.run, checkpointAt: now };
    next.revision = randomUUID();
    persist(next);
  }
  function correct(delta, ticks) {
    const start = restored;
    restored = null;
    if (!start || delta < 0 || ticks > start.until || state.revision !== start.state.revision) return shiftTimer(state, delta);
    if (state.deadline === start.state.deadline) return state;
    // Cues may have been recorded since. Keep them, on the same countdown.
    const at = state.automation?.at + start.state.deadline - state.deadline;
    return { ...start.state, ...(state.automation && { automation: { ...state.automation, at } }) };
  }
  function sampleTime() {
    const { now, ticks, delta } = sampleClock();
    const corrected = delta ? correct(delta, ticks) : state;
    if (corrected !== state || (retryAt != null && ticks >= retryAt)) {
      // Keep the same revision and event log. A failed background write
      // must not blank the display. Commands still require a successful save.
      if (corrected.deadline !== state.deadline) cues?.shiftCheck(corrected.deadline - state.deadline);
      state = corrected;
      try { persist(state); }
      catch { retryAt = ticks + 5000; }
    }
    return now;
  }
  function checkpoint(now, view) {
    return journal.accrue(state.run, state, now, () => view || currentView(now));
  }
  function addHistory(now, reason) {
    const run = journal.report(checkpoint(now), state, now, reason);
    return run ? [...(state.history || []), run].slice(-journal.MAX_RUNS) : state.history || [];
  }
  function commit(next, action, actor, now, detail = {}) {
    // Entering walkout music records the manual finish. Previewing it before
    // Start doesn't count, and Undo brings back the original finish, if any.
    if (next.schedule || !next.items?.[next.index]?.post) {
      delete next.serviceEndedAt;
    } else if (action !== 'undo' && action !== 'load' && next.serviceEndedAt == null &&
               (next.deadline != null || next.run?.startedAt != null || state.schedule)) {
      const prior = scheduled(state, now);
      next.serviceEndedAt = prior.schedule && prior.starts && prior.items[prior.index]?.post
        ? prior.starts[prior.items.findIndex(item => item.post)] : now;
    }
    // Automatic playback advances between commands without rewriting state.index.
    next.events = journal.appendEvent(state.events, action, actor, now, scheduled(next, now), detail);
    const batch = cues?.reserve(next, action, now);
    save(next, now);
    cues?.committed(batch, now, action);
  }
  function close(actor, reason = 'deselect') {
    if (!state.items) {
      // An operator may still be fetching the first plan. Invalidate that
      // load without logging a run or a transition that never happened.
      save({ ...state }, Date.now());
      return true;
    }
    if (state.hold) return false;
    const now = sampleTime();
    const history = addHistory(now, reason);
    const previous = scheduled(state, now);
    commit({ history, events: state.events,
      preferredTimingMode: state.preferredTimingMode || state.timingMode || 'duration' }, reason, actor, now, { runId: previous.run?.id || null, serviceId: previous.id, itemIndex: previous.index });
    return true;
  }
  function send(res, actor) {
    const now = sampleTime();
    const view = currentView(now);
    if (!estimate || estimate.index !== view.index) estimate = forecast(state, view);
    const { order, itemSlots, joinedIndex, serviceEndedAt, ...visible } = timerFields(view);
    const lastAction = state.events?.at(-1) || null;
    res.set('Cache-Control', 'no-store').json({ ...visible, timingMode: view.timingMode || 'duration', revision: state.revision, canSchedule: !!order,
      now, connected: connected(), account: actor ? { username: actor.username, role: actor.role } : undefined,
      canUndo: !!state.undo && !state.hold, lastAction, variance: variance(state, now, view, estimate), capabilities: { productionSuite: 1, timingModes: 1, ...(cues && { cues: 1 }) },
      ...(control && { control: control.snapshot(actor) }),
      ...(cues && { automation: cues.status({ ...view, now }) }) });
  }
  async function readPlan(id) {
    const version = connectionVersion();
    const service = findService(id);
    if (!service) throw new PlanError(404, 'Select a saved service.');
    const opts = { signal: AbortSignal.timeout(20000), apiKey: await pcoApiKey() };
    if (!opts.apiKey) throw new PlanError(400, 'Sign in to Planning Center first.');
    const plan = service.serviceId;
    const type = service.serviceTypeId || await pco.resolveServiceTypeId(plan, opts);
    if (!/^\d+$/.test(type) || !/^\d+$/.test(plan)) throw new PlanError(400, 'Import this service from Planning Center first.');
    const [items, rawTimes] = await Promise.all([pco.listItems(plan, type, opts), pco.listPlanTimes(plan, type, opts)]);
    if (version !== connectionVersion()) throw new PlanError(409, 'Planning Center connection changed. Choose the service again.');
    if (!items.length) throw new PlanError(422, 'This plan has no items.');
    const times = rawTimes.filter(t => Number.isFinite(Date.parse(t.startsAt))).sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || String(a.id).localeCompare(String(b.id)));
    return { id: service.id, name: service.name, serviceId: plan, items, times, planHash: journal.fingerprint(items, times) };
  }
  function planError(err, res) {
    if (err instanceof PlanError) return res.status(err.status).json({ error: err.message });
    return res.status(502).json({ error: err instanceof pco.PcoError ? err.message : 'Could not read the plan.' });
  }
  async function preview(req, res) {
    const id = req.query.id || req.body?.id || state.id;
    try {
      const plan = await readPlan(id);
      const loaded = state.id === id && state.order;
      const previousHash = loaded ? state.planHash || journal.fingerprint(state.order, state.times || []) : null;
      // Older kiosks saved a plan without item ids, so its hash always differs.
      const same = loaded && (previousHash === plan.planHash || (!state.order.some(item => item.id) &&
        journal.fingerprint(withoutIds(state.order), state.times || []) === journal.fingerprint(withoutIds(plan.items), plan.times)));
      res.set('Cache-Control', 'no-store').json({ ...plan, loaded: previousHash != null, previousHash,
        changed: previousHash != null && !same });
    } catch (err) { planError(err, res); }
  }
  app.get('/api/timer', (req, res) => send(res, req.actor));
  app.get('/api/timer/plan', preview);
  app.get('/api/timer/plan/check', preview);
  app.post('/api/timer/plan', preview);
  app.post('/api/timer/plan/check', preview);
  app.get('/api/timer/events', (req, res) => res.set('Cache-Control', 'no-store').json({ events: [...(state.events || [])].reverse() }));
  app.get('/api/timer/history', (req, res) => {
    const now = sampleTime();
    res.set('Cache-Control', 'no-store').json({ runs: [...(state.history || [])].reverse(), active: journal.report(checkpoint(now), state, now) });
  });
  app.get('/api/timer/history/summary', (req, res) => res.set('Cache-Control', 'no-store').json(journal.summarize(state.history || [])));
  app.post('/api/timer', async (req, res) => {
    const body = req.body || {};
    const actor = req.actor;
    const stale = () => body.revision !== state.revision;
    const conflict = () => res.status(409).json({ error: 'Timer changed. Check the current item and retry.' });
    if (stale()) return conflict();
    const permittedDuringHold = new Set(['releaseHold', 'cue', 'clearCue', 'settings', 'display']);
    if (state.hold && !permittedDuringHold.has(body.action)) return res.status(409).json({ error: 'Emergency hold is active. Release the hold before changing playback.', code: 'held' });
    try {
      if (body.action === 'load') {
        const plan = await readPlan(body.id);
        if (req.controlCurrent && !req.controlCurrent()) return conflict();
        if (stale() || findService(body.id)?.serviceId !== plan.serviceId || findService(body.id)?.name !== plan.name) return conflict();
        if (body.planHash && body.planHash !== plan.planHash) return res.status(409).json({ error: 'The Planning Center plan changed. Review the updated plan before loading.', code: 'plan_changed' });
        const now = sampleTime();
        const next = { id: plan.id, name: plan.name, items: plan.items, order: plan.items, times: plan.times,
          planHash: plan.planHash, planTimeId: defaultTime(plan.times, now, plan.items), itemSlots: plan.items.map((_, index) => index),
          index: 0, remaining: plan.items[0].seconds * 1000, deadline: null, itemElapsedMs: 0, itemRunStartedAt: null,
          timingMode: 'duration', preferredTimingMode: state.preferredTimingMode || state.timingMode || 'duration',
          warning: state.warning ?? 60, showNext: state.showNext ?? true,
          history: addHistory(now, 'replaced'), events: state.events };
        if (next.preferredTimingMode === 'schedule') {
          const timed = changeTimingMode(next, 'schedule', next.planTimeId, now);
          if (timed) Object.assign(next, timed);
        }
        next.run = journal.makeRun(next, now);
        commit(next, 'load', actor, now);
        activate(plan.id);
      } else {
        if (!state.items) return res.status(400).json({ error: 'Load a service first.' });
        const now = sampleTime();
        const view = currentView(now);
        if (state.schedule && !['schedule','settings','cue','clearCue','hold','display'].includes(body.action) && body.indexAtClick !== view.index) return conflict();
        const run = checkpoint(now, view);
        if (body.action === 'display') {
          commit({ ...state, run }, 'display', actor, now);
        } else if (body.action === 'hold') {
          const remaining = view.deadline == null ? view.remaining : view.deadline - now;
          commit({ ...view, run, schedule: null, remaining, deadline: null, undo: null,
            itemElapsedMs: elapsedItem(view, now), itemRunStartedAt: null,
            hold: { at: now, by: actor?.username || 'Local kiosk' } }, 'hold', actor, now);
          return send(res, actor);
        } else if (body.action === 'releaseHold') {
          if (!state.hold) return res.status(400).json({ error: 'No emergency hold is active.' });
          commit({ ...state, run, hold: null, undo: null }, 'releaseHold', actor, now);
          return send(res, actor);
        } else if (body.action === 'undo') {
          if (!state.undo) return res.status(400).json({ error: 'No timer action to undo.' });
          const prior = state.undo.action;
          const restored = { ...state.undo.fields, run, history: state.history, undo: null };
          const { automatic, interruptedAt, playedMs } = state.undo;
          if (automatic) {
            // The schedule may have advanced during manual control. Keep
            // only time played on the row due now, using its corrected start.
            const current = scheduled(restored, now);
            const slot = current.itemSlots?.[current.index];
            restored.joinedIndex = current.index;
            restored.itemElapsedMs = current.index === automatic.index ? automatic.elapsed : 0;
            if (slot != null && slot === state.itemSlots?.[state.index] && state.itemRunStartedAt != null) {
              restored.itemElapsedMs += Math.max(0, now - state.itemRunStartedAt);
            }
            restored.itemRunStartedAt = now;
          } else if (interruptedAt != null) {
            const slot = restored.itemSlots?.[restored.index] ?? restored.index;
            const played = playedMs == null ? 0 : run.items[slot].actualMs - playedMs;
            restored.itemElapsedMs = elapsedItem(restored, interruptedAt) + played;
            restored.itemRunStartedAt = now;
            if (restored.timingMode !== 'schedule') {
              restored.deadline = now + (restored.deadline - interruptedAt) - played;
            }
          }
          commit(restored, 'undo', actor, now, { undone: prior });
          return send(res, actor);
        } else if (body.action === 'cue' || body.action === 'clearCue') {
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (body.action === 'cue' && (!text || Array.from(text).length > 180)) return res.status(400).json({ error: 'Enter a stage cue of 1–180 characters.' });
          const cue = body.action === 'cue' ? { text, at: now, by: actor?.username || 'Local kiosk' } : null;
          commit({ ...state, run, cue, undo: state.hold ? null : { action: body.action, fields: timerFields(state) } }, body.action, actor, now);
          return send(res, actor);
        } else {
          if (view.timingMode === 'schedule' && ['adjust','duration'].includes(body.action)) {
            return res.status(409).json({ error: 'Switch to Full item length to change the countdown.', code: 'anchored_timing' });
          }
          const change = transition(view, body, now);
          if (!change) return res.status(400).json({ error: 'Invalid command or start time.' });
          if (body.action === 'schedule') {
            const joining = scheduled({ ...view, ...change }, now);
            // Exclusions can change the on-screen index without changing
            // which original row is playing. Carry only that row's elapsed time.
            const current = view.itemSlots?.[view.index] ?? view.index;
            change.joinedIndex = joining.index;
            change.itemElapsedMs = joining.itemSlots?.[joining.index] === current ? elapsedItem(view, now) : 0;
            change.itemRunStartedAt = now;
          }
          const base = body.action === 'settings' || body.action === 'schedule' ? state : { ...view, schedule: null, starts: view.timingMode === 'schedule' ? view.starts : null };
          const next = { ...base, ...change, run };
          next.undo = state.hold ? null : undoPoint(state, view, next, body.action, now);
          commit(next, body.action, actor, now);
          return send(res, actor);
        }
      }
      send(res, actor);
    } catch (err) {
      if (err instanceof PlanError) return res.status(err.status).json({ error: err.message });
      res.status(502).json({ error: err instanceof pco.PcoError ? err.message : 'Could not load or save the timer.' });
    }
  });
  function displaySnapshot(startLabel = 'Service starts in', preLabel = 'Pre-service starts in') {
    const now = sampleTime();
    const view = currentView(now);
    if (!view.items) return { now, active: false };
    let next = view.index + 1;
    if (view.schedule) {
      while (next < view.items.length && !view.items[next].seconds) next++;
    }
    return { now, active: true, name: view.name, title: view.items[view.index]?.title || (view.items[0].pre ? preLabel : startLabel),
      next: view.showNext ? view.items[next]?.title ?? null : null, deadline: view.deadline ?? null,
      remaining: view.remaining, warning: view.warning ?? 60, hold: !!view.hold, cue: view.cue?.text || null,
      mode: view.schedule ? 'Automatic schedule' : view.timingMode === 'schedule' ? 'End item on time' : 'Full item length' };
  }
  return { displaySnapshot, syncClock: sampleTime, cueTick: cues?.tick, revision: () => state.revision, active: () => !!state.items, activeId: () => state.items ? state.id : null, holding: () => !!state.hold, close };
};
module.exports.transition = transition;
module.exports.scheduled = scheduled;
module.exports.variance = variance;
