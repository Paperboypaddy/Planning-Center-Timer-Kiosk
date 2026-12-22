'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const pco = require('./pco');

// The published start anchors the first in-service item. Recompute from
// absolute timestamps so restarts and late joins never stretch the schedule.
function scheduled(state, now) {
  if (!state.schedule) return state;
  const time = state.times.find(t => t.id === state.schedule);
  const items = state.order.filter(item => !item.excluded?.includes(time.id));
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
  return { ...state, items, starts, index, deadline, remaining: deadline - now };
}

function transition(state, { action, index, seconds, showNext, start, timeId }, now) {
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
      if ([60, -60].includes(seconds)) {
        return state.deadline == null ? { remaining: remaining + seconds * 1000 }
          : { deadline: state.deadline + seconds * 1000 };
      }
      break;
    case 'settings':
      if (Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600 && typeof showNext === 'boolean') {
        return { warning: seconds, showNext };
      }
      break;
    case 'schedule': {
      const time = state.times.find(t => t.id === timeId);
      if (!time || !state.order || !Date.parse(time.startsAt)) break;
      const view = scheduled({ ...state, schedule: timeId }, now);
      if (view.items.some(item => item.seconds)) return { schedule: timeId };
      break;
    }
  }
  return null;
}

module.exports = function mountTimer(app, { configPath, findService, pcoApiKey, kiosk, activate }) {
  const file = configPath && configPath + '.timer.json';
  const url = new URL('/timer.html?tv&v=2', kiosk.idleUrl).href;
  let state = { revision: randomUUID() };
  if (file && fs.existsSync(file)) state = JSON.parse(fs.readFileSync(file, 'utf8'));

  function save(next) {
    next.revision = randomUUID();
    if (file) {
      fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    }
    state = next;
  }
  function close() {
    if (state.items) save({});
  }
  function send(res) {
    const now = Date.now();
    const { order, ...view } = scheduled(state, now);
    res.set('Cache-Control', 'no-store').json({ ...view, canSchedule: !!order, now, connected: kiosk.connected });
  }
  app.get('/api/timer', (req, res) => send(res));
  app.post('/api/timer', async (req, res) => {
    const body = req.body || {};
    const stale = () => body.revision !== state.revision;
    const conflict = () => res.status(409).json({ error: 'Timer changed. Check the current item and retry.' });
    if (stale()) return conflict();
    try {
      if (body.action === 'load') {
        const service = findService(body.id);
        if (!service) return res.status(404).json({ error: 'Select a saved service.' });
        const opts = { apiKey: pcoApiKey(), signal: AbortSignal.timeout(20000) };
        if (!opts.apiKey) return res.status(400).json({ error: 'Configure Planning Center in the kiosk panel first.' });
        const plan = service.serviceId;
        const type = service.serviceTypeId || await pco.resolveServiceTypeId(plan, opts);
        if (!/^\d+$/.test(type) || !/^\d+$/.test(plan)) {
          return res.status(400).json({ error: 'Import this service from Planning Center first.' });
        }
        const [items, times] = await Promise.all([
          pco.listItems(plan, type, opts), pco.listPlanTimes(plan, type, opts)
        ]);
        if (!items.length) return res.status(422).json({ error: 'This plan has no items.' });
        if (stale() || findService(body.id)?.serviceId !== plan) return conflict();
        save({ id: service.id, name: service.name, items, order: items,
          times: times.filter(t => Date.parse(t.startsAt)).sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)),
          index: 0, remaining: items[0].seconds * 1000, deadline: null,
          warning: state.warning ?? 60, showNext: state.showNext ?? true });
        activate(service.id);
      } else {
        if (!state.items) return res.status(400).json({ error: 'Load a service first.' });
        if (body.action !== 'display') {
          const now = Date.now();
          const view = scheduled(state, now);
          if (state.schedule && body.action !== 'schedule' && body.action !== 'settings' && body.indexAtClick !== view.index) return conflict();
          const change = transition(view, body, now);
          if (!change) return res.status(400).json({ error: 'Invalid command or start time.' });
          if (body.action === 'settings' || body.action === 'schedule') save({ ...state, ...change });
          else save({ ...view, schedule: null, starts: null, ...change });
          return send(res);
        }
      }
      try { await kiosk.navigate(url); }
      catch { return res.status(502).json({ error: 'Timer saved. Reconnect the TV and tap Show on TV.' }); }
      send(res);
    } catch (err) {
      res.status(502).json({ error: err instanceof pco.PcoError ? err.message : 'Could not load or save the timer.' });
    }
  });
  return { url, active: () => !!state.items, close };
};
module.exports.transition = transition;
module.exports.scheduled = scheduled;
