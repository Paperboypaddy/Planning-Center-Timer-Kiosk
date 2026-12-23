'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const pco = require('./pco');
const journal = require('./timer-history');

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

// Automatic following remains available independently of manually advancing
// with planned item deadlines.
function scheduled(state, now) {
  if (!state.schedule) return state;
  const clock = planClock(state, state.schedule);
  if (!clock) return state;
  const { items, starts } = clock;
  let index = -1;
  for (let i = 0; i < items.length && starts[i] <= now; i++) {
    if (items[i].seconds) index = i;
  }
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
  if (state.schedule) return state.index >= 0 ? Math.max(0, now - state.starts[state.index]) : 0;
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
  if (clock) {
    next.items = clock.items;
    next.itemSlots = clock.itemSlots;
    next.planTimeId = timeId || state.planTimeId;
    next.starts = clock.starts;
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
    case 'schedule': {
      const time = state.times.find(t => t.id === timeId);
      if (!time || !state.order || !Number.isFinite(Date.parse(time.startsAt))) break;
      const view = scheduled({ ...state, schedule: timeId }, now);
      if (view.starts?.length && view.items.some(item => item.seconds)) return { schedule: timeId, planTimeId: timeId, timingMode: 'schedule', preferredTimingMode: 'schedule' };
      break;
    }
  }
  return null;
}

function defaultTime(times, now, order = []) {
  const ongoing = times.filter(time => {
    const start = Date.parse(time.startsAt);
    const duration = journal.planSlots({ order }, time.id).reduce((sum, { item }) => sum + (item.pre || item.post ? 0 : item.seconds * 1000), 0);
    return start <= now && now < start + duration;
  });
  return ongoing.at(-1)?.id || times.reduce((best, time) =>
    !best || Math.abs(Date.parse(time.startsAt) - now) < Math.abs(Date.parse(best.startsAt) - now) ? time : best, null)?.id || null;
}

function variance(state, now) {
  const time = state.times?.find(t => t.id === (state.planTimeId || state.schedule));
  if (!time || !Number.isFinite(Date.parse(time.startsAt))) return null;
  const slots = journal.planSlots(state, time.id);
  const expectedStartAt = Date.parse(time.startsAt);
  const expectedFinishAt = expectedStartAt + slots.reduce((sum, { item }) => sum + (item.pre || item.post ? 0 : item.seconds * 1000), 0);
  const view = scheduled(state, now);
  const remaining = view.deadline == null ? view.remaining : view.deadline - now;
  const future = view.items?.slice(Math.max(0, view.index + 1)).reduce((sum, item) => sum + (item.post ? 0 : (item.seconds || 0) * 1000), 0) || 0;
  const predictedFinishAt = view.items?.[view.index]?.post ? Math.max(expectedFinishAt, now) : now + Math.max(0, remaining || 0) + future;
  return { timeId: time.id, expectedStartAt, expectedFinishAt, predictedFinishAt,
    varianceMs: predictedFinishAt - expectedFinishAt, estimated: !view.schedule, paused: view.deadline == null };
}

function timerFields(state) {
  const { events, history, run, undo, revision, ...fields } = state;
  return fields;
}

class PlanError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

module.exports = function mountTimer(app, { configPath, findService, pcoApiKey, kiosk, nativeConnected = () => false, nativeOnly = false, activate }) {
  const file = configPath && configPath + '.timer.json';
  const url = !kiosk.idleUrl ? null : new URL('/timer.html?tv&v=3', kiosk.idleUrl).href;
  let state = { revision: randomUUID(), events: [], history: [] };
  if (file && fs.existsSync(file)) {
    state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    if (state.items && !state.run) state.run = journal.makeRun(state, Date.now(), true);
    if (state.items && !state.planTimeId) state.planTimeId = state.schedule || defaultTime(state.times || [], Date.now(), state.order || state.items);
  }

  function save(next) {
    next.revision = randomUUID();
    if (file) {
      fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    }
    state = next;
  }
  function checkpoint(now) {
    return journal.accrue(state.run, state, now, scheduled);
  }
  function addHistory(now, reason) {
    const run = journal.report(checkpoint(now), state, now, reason);
    return run ? [...(state.history || []), run].slice(-journal.MAX_RUNS) : state.history || [];
  }
  function commit(next, action, actor, now, detail = {}) {
    next.events = journal.appendEvent(state.events, action, actor, now, next, detail);
    save(next);
  }
  function close(actor, reason = 'deselect') {
    if (!state.items) return true;
    if (state.hold) return false;
    const now = Date.now();
    const history = addHistory(now, reason);
    const previous = state;
    commit({ history, events: state.events, preferredTimingMode: state.preferredTimingMode || state.timingMode || 'duration' }, reason, actor, now, { runId: previous.run?.id || null, serviceId: previous.id, itemIndex: previous.index });
    return true;
  }
  function send(res, actor) {
    const now = Date.now();
    const view = scheduled(state, now);
    const { order, itemSlots, ...visible } = timerFields(view);
    const lastAction = state.events?.at(-1) || null;
    res.set('Cache-Control', 'no-store').json({ ...visible, timingMode: view.timingMode || 'duration', revision: state.revision, canSchedule: !!order,
      now, connected: kiosk.connected || nativeConnected(), account: actor ? { username: actor.username, role: actor.role } : undefined,
      canUndo: !!state.undo && !state.hold, lastAction, variance: variance(state, now), capabilities: { productionSuite: 1, timingModes: 1 } });
  }
  async function readPlan(id) {
    const service = findService(id);
    if (!service) throw new PlanError(404, 'Select a saved service.');
    const opts = { apiKey: await pcoApiKey(), signal: AbortSignal.timeout(20000) };
    if (!opts.apiKey) throw new PlanError(400, 'Configure Planning Center in the kiosk panel first.');
    const plan = service.serviceId;
    const type = service.serviceTypeId || await pco.resolveServiceTypeId(plan, opts);
    if (!/^\d+$/.test(type) || !/^\d+$/.test(plan)) throw new PlanError(400, 'Import this service from Planning Center first.');
    const [items, rawTimes] = await Promise.all([pco.listItems(plan, type, opts), pco.listPlanTimes(plan, type, opts)]);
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
      const previousHash = state.id === id && state.order ? state.planHash || journal.fingerprint(state.order, state.times || []) : null;
      res.set('Cache-Control', 'no-store').json({ ...plan, loaded: previousHash != null, previousHash,
        changed: previousHash != null && previousHash !== plan.planHash });
    } catch (err) { planError(err, res); }
  }
  app.get('/api/timer', (req, res) => send(res, req.actor));
  app.get('/api/timer/plan', preview);
  app.get('/api/timer/plan/check', preview);
  app.post('/api/timer/plan', preview);
  app.post('/api/timer/plan/check', preview);
  app.get('/api/timer/events', (req, res) => res.set('Cache-Control', 'no-store').json({ events: [...(state.events || [])].reverse() }));
  app.get('/api/timer/history', (req, res) => {
    const now = Date.now();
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
        if (stale() || findService(body.id)?.serviceId !== plan.serviceId || findService(body.id)?.name !== plan.name) return conflict();
        if (body.planHash && body.planHash !== plan.planHash) return res.status(409).json({ error: 'The Planning Center plan changed. Review the updated plan before loading.', code: 'plan_changed' });
        const now = Date.now();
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
        const now = Date.now();
        const view = scheduled(state, now);
        if (state.schedule && !['schedule','settings','cue','clearCue','hold','display'].includes(body.action) && body.indexAtClick !== view.index) return conflict();
        const run = checkpoint(now);
        if (body.action === 'display') {
          commit({ ...state, run }, 'display', actor, now);
        } else if (body.action === 'hold') {
          const remaining = view.deadline == null ? view.remaining : view.deadline - now;
          commit({ ...view, run, schedule: null, starts: null, remaining, deadline: null, undo: null,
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
          const base = body.action === 'settings' || body.action === 'schedule' ? state : { ...view, schedule: null, starts: view.timingMode === 'schedule' ? view.starts : null };
          const next = { ...base, ...change, run, undo: state.hold ? null : { action: body.action, fields: timerFields(state) } };
          commit(next, body.action, actor, now);
          return send(res, actor);
        }
      }
      try { if (!nativeOnly && (kiosk.connected || !nativeConnected())) await kiosk.navigate(url); }
      catch { return res.status(502).json({ error: 'Timer saved. Reconnect the TV and tap Show on TV.' }); }
      send(res, actor);
    } catch (err) {
      if (err instanceof PlanError) return res.status(err.status).json({ error: err.message });
      res.status(502).json({ error: err instanceof pco.PcoError ? err.message : 'Could not load or save the timer.' });
    }
  });
  function displaySnapshot() {
    const now = Date.now();
    const view = scheduled(state, now);
    if (!view.items) return { now, active: false };
    return { now, active: true, name: view.name, title: view.items[view.index]?.title || 'Service starts in',
      next: view.showNext ? view.items[view.index + 1]?.title : null, deadline: view.deadline ?? null,
      remaining: view.remaining, warning: view.warning ?? 60, hold: !!view.hold, cue: view.cue?.text || null,
      mode: view.schedule ? 'Automatic schedule' : view.timingMode === 'schedule' ? 'End item on time' : 'Full item length' };
  }
  return { url, displaySnapshot, revision: () => state.revision, active: () => !!state.items, holding: () => !!state.hold, close };
};
module.exports.transition = transition;
module.exports.scheduled = scheduled;
module.exports.variance = variance;
