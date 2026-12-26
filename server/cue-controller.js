'use strict';

const { randomUUID } = require('node:crypto');
const { due, nextCue } = require('./cues');
const presenter = require('./propresenter');

// One controller per kiosk. The run's ledger lives in the same atomic file as
// playback, outside undo. Only the settings and definitions live in config.
function mountCues(api, { config, save, cueHttp, read, persist, scheduled, sampleTime, elapsedMs }) {
  const service = () => config().services.find(item => item.id === read().id);
  const cues = () => service()?.cues || [];
  const items = () => (read().order || read().items || []).filter(item => item.id);
  // A stop invalidates delayed enable requests, even if the same service
  // and settings are still loaded. Stopping never needs a fresh snapshot.
  const revision = () => [read().run?.id, config().cuesRevision, read().automation?.stop].join(':');
  const enabled = () => !!config().proPresenter && read().automation?.armed === revision();
  const position = (state, now) => ({ ...scheduled(state, now), now });
  const key = cue => cue.itemId + ':' + cue.id;
  const pending = () => {
    const used = new Set(read().automation?.used);
    return cues().filter(cue => !used.has(key(cue)));
  };
  const sending = new Set();
  function status(view) {
    const ids = new Set(items().map(item => item.id));
    const configured = !!config().proPresenter && cues().some(cue => ids.has(cue.itemId));
    return { revision: revision(), configured, enabled: enabled(),
      next: enabled() ? nextCue(view, pending()) : null, recent: (read().automation?.recent || []).filter(record => !sending.has(record)) };
  }
  function respond(req, res) {
    const now = sampleTime();
    res.json({ ...status(position(read(), now)), serviceId: service()?.id || null,
      cues: cues(), items: items().map(({ id, title }) => ({ id, title })),
      ...(req.actor.role === 'admin' && { connection: config().proPresenter || null }) });
  }

  // Reserve before dispatch, including missed cues. Never retry an ambiguous
  // send after a crash. Persisting a result must not roll back later commands.
  let checkedAt = read().automation?.at;
  function reserve(next, action, now) {
    const state = read();
    if (!state.run || next.run?.id !== state.run.id || !state.automation) return [];
    const ledger = state.automation;
    next.automation = ledger;
    if (!enabled()) return [];
    const available = pending();
    const current = position(state, now);
    const elapsed = action === 'hold' ? [] :
      due(position(state, checkedAt ?? ledger.at), current, available);
    const changed = action === 'tick' ? [] : due(current, position(next, now), available, action);
    const used = new Set(ledger.used);
    const batch = [];
    let recent = ledger.recent;
    for (const { cue, at, missed } of [...elapsed, ...changed]) {
      if (used.has(key(cue))) continue;
      used.add(key(cue));
      // An interrupted send stays failed until its success is confirmed.
      const record = { cue, at, status: missed ? 'missed' : 'failed' };
      recent = [record, ...recent].slice(0, 10);
      if (!missed) batch.push(record);
    }
    if (action !== 'tick' || recent !== ledger.recent) {
      next.automation = { ...ledger, at: now, used: [...used], recent };
    }
    return batch;
  }

  let inFlight = 0;
  async function deliver(cue) {
    if (inFlight >= 8) return false;
    inFlight++;
    try {
      await presenter.send(cueHttp, config().proPresenter, cue);
      return true;
    } catch { return false; }
    finally { inFlight--; }
  }
  function finish(record, status) {
    sending.delete(record);
    const ledger = read().automation;
    if (status === record.status || !ledger?.recent.includes(record)) return;
    const recent = ledger.recent.map(item => item === record ? { ...record, status } : item);
    try { persist({ ...read(), automation: { ...ledger, recent } }); }
    catch { /* Reservation already saved. Never send twice. */ }
  }

  // Preserve the order of automatic commands. A slow "show" must not
  // overwrite a later "clear". Superseded work never reaches a new target.
  const queue = [];
  let draining = false;
  async function drain() {
    draining = true;
    while (queue.length) {
      const { record, version, expires } = queue.shift();
      if (revision() !== version || !enabled() || elapsedMs() > expires) {
        finish(record, 'missed');
        continue;
      }
      finish(record, await deliver(record.cue) ? 'sent' : 'failed');
    }
    draining = false;
  }
  function committed(batch, now, action) {
    checkedAt = now;
    if (action === 'hold' || action === 'releaseHold') {
      for (const { record } of queue.splice(0)) finish(record, 'missed');
    }
    // A slow output can span a clock correction. Measure the remaining
    // delivery window in elapsed time and retain wall time for the report.
    const ticks = batch.length && elapsedMs();
    for (const record of batch) {
      if (sending.size >= 8) continue; // Already reserved as failed.
      sending.add(record);
      queue.push({ record, version: revision(), expires: ticks + 2000 - (now - record.at) });
    }
    if (!draining && queue.length) void drain();
  }
  function tick() {
    if (!enabled()) return;
    const now = sampleTime();
    const next = { ...read() };
    const batch = reserve(next, 'tick', now);
    if (next.automation !== read().automation) {
      try { persist(next); }
      catch { return; } // Do not send without durable deduplication.
    }
    committed(batch, now);
  }

  const stale = res => res.status(409).json({ error: 'Cues or service changed. Refresh and try again.' });
  api.get('/api/cues', respond);
  api.post('/api/cues/connections', (req, res) => {
    const body = req.body || {};
    if (body.revision !== revision()) return stale(res);
    const target = presenter.connection(body.connection);
    if (!target && body.connection !== null) return res.status(400).json({ error: 'Enter a private IPv4 address and port 1–65535.' });
    save({ proPresenter: target, cuesRevision: randomUUID() });
    respond(req, res);
  });
  api.post('/api/cues', (req, res) => {
    const body = req.body || {};
    const active = service();
    if (!active || body.serviceId !== active.id || body.revision !== revision()) return stale(res);
    const ids = new Set(items().map(item => item.id));
    const previous = new Map(cues().map(cue => [cue.id, cue]));
    const list = body.cues;
    if (!Array.isArray(list) || list.length > 50 || list.some(cue => !cue ||
        (cue.id != null && !previous.has(cue.id)) ||
        (!ids.has(cue.itemId) && previous.get(cue.id)?.itemId !== cue.itemId))) {
      return res.status(400).json({ error: 'Use up to 50 cues for items on this service.' });
    }
    const checked = presenter.rules(list.map(cue => ({ ...cue, id: cue.id ?? randomUUID() })));
    if (!checked) return res.status(400).json({ error: 'Check the cue timing, macro or timer ID, or stage message.' });
    save({ services: config().services.map(s => s === active ? { ...s, cues: checked } : s), cuesRevision: randomUUID() });
    respond(req, res);
  });
  api.post('/api/cues/enabled', (req, res) => {
    const body = req.body || {};
    if (typeof body.enabled !== 'boolean') return res.status(400).json({ error: 'Choose on or off.' });
    if (body.enabled && body.revision !== revision()) return stale(res);
    const now = sampleTime();
    if (body.enabled && !status(position(read(), now)).configured) {
      return res.status(409).json({ error: 'Save a connection and a matching cue first.' });
    }
    // Even when already off, a stop must supersede any pending enable
    // for this run. An idle kiosk has no run to invalidate.
    if (read().run && (!body.enabled || !enabled())) {
      const ledger = read().automation || { used: [], recent: [] };
      // A rule can move away from an item and back. Keep its old matches
      // until the rule itself is deleted, so edits cannot replay it.
      const active = new Set(cues().map(cue => cue.id));
      const used = ledger.used.filter(match => active.has(match.split(':')[1]));
      const next = { ...ledger, at: now, used,
        armed: body.enabled ? revision() : null };
      if (!body.enabled) next.stop = randomUUID();
      persist({ ...read(), automation: next });
      checkedAt = now;
    }
    respond(req, res);
  });
  api.post('/api/cues/test', async (req, res) => {
    const body = req.body || {};
    if (!service() || body.serviceId !== service().id || body.revision !== revision()) return stale(res);
    const cue = cues().find(c => c.id === body.id);
    if (!cue || !config().proPresenter) return res.status(400).json({ error: 'Save the connection and cue first.' });
    if (read().hold) return res.status(409).json({ error: 'Release emergency hold first.' });
    if (!await deliver(cue)) return res.status(502).json({ error: 'Could not send the cue to ProPresenter.' });
    respond(req, res);
  });
  function shiftCheck(delta) {
    if (checkedAt != null) checkedAt += delta;
  }
  return { reserve, committed, tick, status, shiftCheck };
}

module.exports = { mountCues };
