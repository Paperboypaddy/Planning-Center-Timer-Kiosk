'use strict';

const auth = require('./auth');

// Only the administrator's preference survives a restart. The current holder
// is a specific session (or the single trusted local window identity), never
// a username, IP address or device identifier from a request.
function mountControl(api, { now, newId, enabled, setEnabled, scope }) {
  let holder = null;
  let revision = newId();
  function change(next) {
    holder = next;
    revision = newId();
  }
  function current() {
    if (!holder) return;
    const { actor, token, last } = holder;
    const elapsed = now() - last;
    if (elapsed < 0 || elapsed >= 30000 || actor.role === 'viewer' ||
        (!actor.local && auth.getSession(token, scope) !== actor)) change(null);
  }
  function snapshot(actor) {
    current();
    const mine = !!holder && holder.actor === actor;
    if (mine) holder.last = now();
    return { enabled: enabled(), revision, holder: holder?.actor.username ?? null, mine };
  }

  api.post('/api/timer/control', (req, res) => {
    const { action, revision: expected } = req.body || {};
    const admin = req.actor.role === 'admin';
    current();
    const conflict = () => res.status(409).json({ error: 'Timer control changed. Refresh and try again.' });
    const denied = () => res.status(403).json({ error: 'Only an administrator can do that.' });
    if (expected !== revision) return conflict();
    if (action === 'enable' || action === 'disable') {
      if (!admin) return denied();
      if (enabled() !== (action === 'enable')) {
        setEnabled(action === 'enable');
        change(null);
      }
    } else if (action === 'take') {
      if (!enabled() || holder) return conflict();
      change({ actor: req.actor, token: auth.sessionToken(req), last: now() });
    } else if (action === 'release') {
      if (!holder) return conflict();
      if (!admin && holder.actor !== req.actor) return denied();
      change(null);
    } else {
      return res.status(400).json({ error: 'Choose a timer control action.' });
    }
    res.json(snapshot(req.actor));
  });

  function allows(req, activeId) {
    if (req.method !== 'POST') return true;
    const playback = (req.path === '/timer' && req.body?.action !== 'hold') ||
      req.path === '/deselect' || (req.path === '/services/remove' && activeId && req.body?.id === activeId) ||
      (req.path === '/cues/enabled' && req.body?.enabled === true) || req.path === '/cues/test';
    if (!playback) return true;
    current();
    if (enabled() && holder?.actor !== req.actor) return false;
    // A plan may take time to arrive. A handoff during the fetch invalidates
    // the command even when the same device has taken control again.
    if (req.path === '/timer' && req.body?.action === 'load') {
      const atStart = revision;
      req.controlCurrent = () => {
        current();
        return revision === atStart;
      };
    }
    return true;
  }

  return { snapshot, allows };
}

module.exports = { mountControl };
