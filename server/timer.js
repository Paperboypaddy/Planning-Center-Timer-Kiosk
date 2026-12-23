'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const pco = require('./pco');
const journal = require('./timer-history');

// The published start anchors the first in-service item. Recompute from
// absolute timestamps so restarts and late joins never stretch the schedule.
function scheduled(state, now) {
  if (!state.schedule) return state;
  const time = state.times?.find(t => t.id === state.schedule);
  if (!time || !Array.isArray(state.order) || !Number.isFinite(Date.parse(time.startsAt))) return state;
  const slots = journal.planSlots(state, time.id);
  const items = slots.map(({ item }) => item);
  if (!items.some(item => item.seconds > 0)) return state;
  const pre = items.reduce((sum, item) => sum + (item.pre ? item.seconds : 0), 0);
  let cursor = Date.parse(time.startsAt) - pre * 1000;
  const starts = items.map(item => {
    const start = cursor;
    cursor += item.seconds * 1000;
    return start;
  });
  let index = -1;
  for (let i = 0; i < items.length && starts[i] <= now; i++) {
    if (items[i].seconds) index = i;
  }
  const deadline = index < 0 ? starts[0] : starts[index] + items[index].seconds * 1000;
  return { ...state, items, itemSlots: slots.map(({ index: slot }) => slot), starts, index, deadline, remaining: deadline - now };
}

function transition(state, { action, index, seconds, showNext, timeId }, now) {
  const remaining = state.deadline == null ? state.remaining : state.deadline - now;
  switch (action) {
    case 'start':
      if (state.deadline == null) return { deadline: now + remaining };
      break;
    case 'pause':
      return { remaining, deadline: null };
    case 'jump':
      if (Number.isInteger(index) && state.items[index]) {
        const duration = state.items[index].seconds * 1000;
        return { index, remaining: duration, deadline: state.deadline == null ? null : now + duration };
      }
      break;
    case 'reset':
      if (state.index < 0) break;
      return { remaining: state.items[state.index].seconds * 1000, deadline: null };
    case 'adjust':
      if (Number.isInteger(seconds) && seconds !== 0 && Math.abs(seconds) <= 86400) {
        const next = remaining + seconds * 1000;
        if (Math.abs(next) > 86400000) break;
        return state.deadline == null ? { remaining: next } : { deadline: state.deadline + seconds * 1000 };
      }
      break;
    case 'duration':
      if (state.index >= 0 && Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400) {
        return { remaining: seconds * 1000, deadline: state.deadline == null ? null : now + seconds * 1000 };
      }
      break;
    case 'settings':
      if (Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600 && typeof showNext === 'boolean') {
        return { warning: seconds, showNext };
      }
      break;
    case 'schedule': {
      const time = state.times.find(t => t.id === timeId);
      if (!time || !state.order || !Number.isFinite(Date.parse(time.startsAt))) break;
      const view = scheduled({ ...state, schedule: timeId }, now);
      if (view.starts?.length && view.items.some(item => item.seconds)) return { schedule: timeId, planTimeId: timeId };
      break;
    }
  }
  return null;
}

function defaultTime(times, now) {
  return times.find(time => Date.parse(time.startsAt) >= now)?.id || times.at(-1)?.id || null;
}

function variance(state, now) {
  const time = state.times?.find(t => t.id === (state.planTimeId || state.schedule));
  if (!time || !Number.isFinite(Date.parse(time.startsAt))) return null;
  const slots = journal.planSlots(state, time.id);
  const expectedStartAt = Date.parse(time.startsAt);
  const expectedFinishAt = expectedStartAt + slots.reduce((sum, { item }) => sum + (item.pre ? 0 : item.seconds * 1000), 0);
  const view = scheduled(state, now);
  const remaining = view.deadline == null ? view.remaining : view.deadline - now;
  const future = view.items?.slice(Math.max(0, view.index + 1)).reduce((sum, item) => sum + (item.seconds || 0) * 1000, 0) || 0;
  const predictedFinishAt = now + Math.max(0, remaining || 0) + future;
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

module.exports = function mountTimer(app, { configPath, findService, pcoApiKey, kiosk, activate }) {
  const file = configPath && configPath + '.timer.json';
  const url = new URL('/timer.html?tv&v=3', kiosk.idleUrl).href;
  let state = { revision: randomUUID(), events: [], history: [] };
  if (file && fs.existsSync(file)) {
    state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    if (state.items && !state.run) state.run = journal.makeRun(state, Date.now(), true);
    if (state.items && !state.planTimeId) state.planTimeId = state.schedule || defaultTime(state.times || [], Date.now());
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
    commit({ history, events: state.events }, reason, actor, now, { runId: previous.run?.id || null, serviceId: previous.id, itemIndex: previous.index });
    return true;
  }
  function send(res, actor) {
    const now = Date.now();
    const view = scheduled(state, now);
    const { order, itemSlots, ...visible } = timerFields(view);
    const lastAction = state.events?.at(-1) || null;
    res.set('Cache-Control', 'no-store').json({ ...visible, revision: state.revision, canSchedule: !!order,
      now, connected: kiosk.connected, account: actor ? { username: actor.username, role: actor.role } : undefined,
      canUndo: !!state.undo && !state.hold, lastAction, variance: variance(state, now), capabilities: { productionSuite: 1 } });
  }
  async function readPlan(id) {
    const service = findService(id);
    if (!service) throw new PlanError(404, 'Select a saved service.');
    const opts = { apiKey: pcoApiKey(), signal: AbortSignal.timeout(20000) };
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
          planHash: plan.planHash, planTimeId: defaultTime(plan.times, now), itemSlots: plan.items.map((_, index) => index),
          index: 0, remaining: plan.items[0].seconds * 1000, deadline: null,
          warning: state.warning ?? 60, showNext: state.showNext ?? true,
          history: addHistory(now, 'replaced'), events: state.events };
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
          const change = transition(view, body, now);
          if (!change) return res.status(400).json({ error: 'Invalid command or start time.' });
          const base = body.action === 'settings' || body.action === 'schedule' ? state : { ...view, schedule: null, starts: null };
          const next = { ...base, ...change, run, undo: state.hold ? null : { action: body.action, fields: timerFields(state) } };
          commit(next, body.action, actor, now);
          return send(res, actor);
        }
      }
      try { await kiosk.navigate(url); }
      catch { return res.status(502).json({ error: 'Timer saved. Reconnect the TV and tap Show on TV.' }); }
      send(res, actor);
    } catch (err) {
      if (err instanceof PlanError) return res.status(err.status).json({ error: err.message });
      res.status(502).json({ error: err instanceof pco.PcoError ? err.message : 'Could not load or save the timer.' });
    }
  });
  return { url, revision: () => state.revision, active: () => !!state.items, holding: () => !!state.hold, close };
};
module.exports.transition = transition;
module.exports.scheduled = scheduled;
module.exports.variance = variance;
