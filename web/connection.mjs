import { handoffAction } from './timer.mjs';

const readTimeout = 5000;
const changed = 'The timer changed. Check the current item and try again.';
const uncertain = 'The kiosk did not confirm the change. Check the timer before trying again.';
const clear = { message: '', code: '' };

function connectionError(error) {
  switch (error?.code) {
    case 'certificate_changed': return error.message;
    case 'remote_unavailable':
      return 'Cannot reach the local remote. Check that it is running on this computer. If it restarted, open the new link in the terminal.';
    case 'kiosk_unavailable':
      return 'The remote cannot reach the kiosk. Check the kiosk’s power and network connection.';
    case 'invalid_timer':
      return 'The kiosk returned an unreadable timer. Check that the remote and kiosk versions are compatible.';
    default: return 'No reply from the kiosk. Check your network and the kiosk.';
  }
}

function isSnapshot(timer) {
  if (typeof timer?.revision !== 'string' || !timer.revision || !Number.isFinite(timer.now) ||
      !['admin', 'operator', 'viewer'].includes(timer.account?.role)) return false;
  if (timer.items === undefined) return true; // Idle kiosk.
  return Array.isArray(timer.items) && timer.items.length > 0 &&
    timer.items.every(item => typeof item?.title === 'string' && Number.isFinite(item.seconds)) &&
    (timer.times == null || (Array.isArray(timer.times) && timer.times.every(time => time && typeof time === 'object'))) &&
    Number.isInteger(timer.index) && timer.index >= -1 && timer.index < timer.items.length &&
    Number.isFinite(timer.deadline ?? timer.remaining);
}

// Only reads run on a timer. A command supersedes a pending poll, never another
// command. The request identity also protects against a late reply after logout.
export function createConnection({ request, onChange, clock = globalThis, now = () => performance.now() }) {
  const initial = { phase: 'connecting', timer: null, receivedAt: 0, busy: false,
    retrying: false, retryAt: null, ...clear };
  let state = initial;
  let active = false;
  let pending, wake, failures = 0;
  // Keep a failed command visible across reconnects and successful polls.
  let feedback = clear;

  function publish(changes) {
    state = { ...state, ...changes };
    onChange(state);
  }

  function cancel() {
    clock.clearTimeout(wake);
    pending?.abort();
    pending = null;
  }

  function offline(error) {
    const mismatch = error?.code === 'certificate_changed';
    let message = connectionError(error);
    let retryAt = null;
    if (!mismatch) {
      if (feedback.code === 'unconfirmed') message += ' ' + uncertain;
      const delay = Math.min(15000, 1000 * 2 ** failures++);
      retryAt = now() + delay;
      wake = clock.setTimeout(() => sync(), delay);
    }
    publish({ phase: 'offline', busy: false, message, code: error?.code || '', retrying: !mismatch, retryAt });
  }

  async function send(body, path, controller) {
    const limit = body?.action === 'load' ? 30000 : readTimeout;
    const started = now(), wallStart = Date.now();
    const timeout = clock.setTimeout(() => controller.abort(), limit);
    // A suspended tab can resume while the old fetch is still waiting. Bound
    // the wait even if cancellation does not reach the transport immediately.
    const { signal } = controller;
    const aborted = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error()), { once: true });
    });
    try {
      const response = request(path, path === '/api/deselect' ? { revision: body.revision } : body, { signal });
      const result = await Promise.race([response, aborted]);
      // A reply can run before the timeout after a suspended tab wakes.
      // Check wall time too, since performance.now() can pause during sleep.
      if (signal.aborted || now() - started >= limit || Date.now() - wallStart >= limit) throw new Error();
      if (path === '/api/deselect' && !result?.ok) throw new Error();
      if (path === '/api/timer/control' && !result?.revision) throw new Error();
      if (path === '/api/timer' && !isSnapshot(result)) throw Object.assign(new Error(), { code: 'invalid_timer' });
      return result;
    } finally {
      clock.clearTimeout(timeout);
    }
  }

  async function sync(body, refresh = false) {
    cancel();
    const controller = new AbortController();
    pending = controller;
    if (body) publish({ busy: true, ...feedback });
    else if (refresh) publish({ phase: 'connecting', retrying: false, retryAt: null, ...feedback });
    else if (state.retryAt !== null) publish({ retryAt: null });

    const path = body?.action === 'deselect' ? '/api/deselect'
      : ['take', 'release'].includes(body?.action) ? '/api/timer/control' : '/api/timer';
    let result;
    try {
      result = await send(body, path, controller);
    } catch (error) {
      if (controller !== pending) return false;
      pending = null;
      if (error?.status === 401) {
        active = false;
        publish({ ...initial, phase: 'expired', message: 'Your session ended. Sign in again.' });
      } else if (body && ((error?.status >= 400 && error.status < 500) ||
          (body.action === 'load' && error?.status === 502 && error.code === 'load_failed'))) {
        // A conflict may be another operator, a scheduled transition or a role
        // change. Refresh before re-enabling controls. Never resubmit the action.
        feedback = { message: error.message || changed, code: error.code || '' };
        await sync(undefined, true);
      } else {
        if (body) feedback = { message: uncertain, code: 'unconfirmed' };
        offline(error);
      }
      return false;
    }
    if (controller !== pending) return false;
    pending = null;
    if (path !== '/api/timer') {
      // Handoff and deselect acknowledge without a fresh timer snapshot.
      await sync(undefined, true);
    } else {
      failures = 0;
      wake = clock.setTimeout(() => sync(), 1000);
      publish({ phase: 'online', timer: result, receivedAt: now(), busy: false, retrying: false, retryAt: null, ...feedback });
    }
    return true;
  }

  function retry() {
    if (active && !state.busy && state.phase !== 'connecting') return sync(undefined, true);
  }

  return {
    start() {
      if (active) return;
      active = true;
      failures = 0;
      feedback = clear;
      state = initial;
      return sync(undefined, true);
    },
    stop() {
      active = false;
      cancel();
      state = initial;
    },
    retry,
    resume() {
      if (active && !state.busy && state.code !== 'certificate_changed') return sync(undefined, true);
    },
    dismiss() {
      feedback = clear;
      if (state.phase === 'online') publish(feedback);
    },
    async command(body, expectedRevision, expectedIndex) {
      const { timer } = state;
      if (!active || state.phase !== 'online' || state.busy || timer.account.role === 'viewer') return false;
      if ((expectedRevision !== undefined && expectedRevision !== timer.revision) ||
          (expectedIndex !== undefined && expectedIndex !== timer.index)) {
        feedback = { message: changed, code: 'changed' };
        publish(feedback);
        return false;
      }
      if (now() - state.receivedAt > readTimeout) {
        feedback = { message: 'Check the refreshed timer and try again.', code: 'stale' };
        await retry();
        return false;
      }
      const handoff = body.action === 'take' || body.action === 'release';
      if (handoff && handoffAction(timer) !== body.action) return false;
      if (!handoff && timer.control?.enabled && !timer.control.mine && body.action !== 'hold') return false;
      feedback = clear;
      if (handoff) return sync({ action: body.action, revision: timer.control.revision });
      return sync({ ...body, revision: timer.revision, indexAtClick: timer.index });
    },
  };
}
