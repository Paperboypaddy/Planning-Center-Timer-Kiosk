import { createConnection } from './connection.mjs';
import { timerView, formatDuration, serviceDetails } from './timer.mjs';
import { createServices } from './services.mjs';
import { createReport } from './report.mjs';
import { createEditor } from './edit.mjs';

const byId = id => document.getElementById(id);
function text(id, value) {
  const node = byId(id);
  if (node.textContent !== value) node.textContent = value;
}
function show(id, visible) { byId(id).toggleAttribute('hidden', !visible); }

let config, session, state, view, orderKey;
async function request(path, body, { signal } = {}) {
  const headers = { 'X-Service-Timer': 'web', 'Content-Type': 'application/json' };
  if (session) headers['X-Panel-Session'] = session;
  let response, data;
  try {
    response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers,
      credentials: 'omit', redirect: 'error', signal: signal || AbortSignal.timeout(9000), body: JSON.stringify(body) });
    data = await response.json();
  } catch {
    throw Object.assign(new Error('Cannot reach the local remote. Open the current link from the terminal.'),
      { code: 'remote_unavailable' });
  }
  if (!response.ok) throw Object.assign(new Error(data.error || 'The kiosk could not complete the request.'),
    { status: response.status, code: data.code, retryAfter: Number(response.headers.get('Retry-After')) });
  if (path === '/api/auth/login') {
    session = response.headers.get('X-Panel-Session');
    if (!session) throw new Error('Sign-in failed. Check the kiosk and try again.');
  }
  return data;
}

const connection = createConnection({ request, onChange: render });
const common = { request, command: connection.command, expire: () => signIn('Your session ended. Sign in again.') };
const services = createServices({ ...common, dialog: byId('services') });
const report = createReport({ ...common, dialog: byId('report') });
const edit = createEditor({ ...common, dialog: byId('edit') });

function phase(key, label) {
  byId('connection').dataset.phase = key;
  text('connection', label);
}
function signIn(message = '') {
  connection.stop();
  session = state = view = orderKey = null;
  for (const dialog of [services, report, edit]) dialog.close();
  byId('items').replaceChildren();
  text('holder', '');
  show('control', false);
  for (const id of ['name', 'title', 'account', 'message', 'cue', 'announcement', 'up-next', 'help', 'last-action', 'finish', 'clock', 'status', 'position', 'mode']) text(id, '');
  show('console', false);
  show('panel', false);
  show('profile', false);
  show('signin', true);
  phase('signed-out', config.demo ? 'Demo' : 'Signed out');
  text('login-error', message);
  byId(config.demo ? 'enter' : 'username').focus();
}

function waitToSignIn(seconds) {
  const until = Date.now() + seconds * 1000;
  byId('enter').disabled = true;
  const countdown = setInterval(() => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left > 0) return text('login-delay', 'Try again in ' + left + ' s');
    clearInterval(countdown);
    text('login-delay', '');
    text('login-error', '');
    byId('enter').disabled = false;
    phase('signed-out', 'Ready to sign in');
  }, 250);
}

async function login(event) {
  event.preventDefault();
  if (byId('enter').disabled) return;
  const demo = config.demo;
  const body = demo ? { role: event.submitter === byId('watch') ? 'viewer' : 'operator' }
    : { username: byId('username').value.trim(), password: byId('password').value };
  byId('password').value = '';
  byId('enter').disabled = byId('watch').disabled = true;
  phase('connecting', 'Signing in…');
  text('login-error', '');
  let waitSeconds;
  try {
    await request('/api/auth/login', body);
    byId('login').reset();
    show('signin', false);
    show('panel', true);
    show('profile', true);
    connection.start();
  } catch (error) {
    phase('signed-out', 'Signed out');
    text('login-error', error.message);
    if (error.code === 'certificate_changed') {
      show('login', false);
      show('reload', true);
      byId('reload').focus();
    } else if (!demo) {
      byId('password').focus();
      if (error.status === 429) waitSeconds = error.retryAfter;
    }
  } finally {
    byId('enter').disabled = byId('watch').disabled = false;
    if (waitSeconds > 0) waitToSignIn(waitSeconds);
  }
}

byId('logout').onclick = async () => {
  const done = request('/api/auth/logout', {});
  signIn();
  byId('login').hidden = true;
  try { await done; }
  catch { text('login-error', 'Signed out here. The kiosk could not confirm sign-out.'); }
  show('login', true);
  byId(config.demo ? 'enter' : 'username').focus();
};

function updateClock() {
  if (!view?.active) return;
  const { timer, phase, receivedAt } = state;
  const current = phase === 'online' ? timerView(timer, performance.now() - receivedAt) : view;
  text('clock', current.clock);
  const clock = byId('clock');
  clock.classList.toggle('long', current.clock.length > 6);
  clock.classList.toggle('extra-long', current.clock.length > 10);
  const spoken = (phase === 'online' ? '' : 'Last reading. ') + current.spoken;
  if (clock.getAttribute('aria-label') !== spoken) clock.setAttribute('aria-label', spoken);
  byId('timer').dataset.tone = phase === 'online' ? current.tone : 'stale';
  text('status', phase === 'online' ? current.status : 'Last reading · ' + current.status);
  if (phase === 'online') text('announcement', [current.title, current.status, current.mode].join('. '));
}

// Reuse item nodes across polls so keyboard focus and the scroll position
// survive changes to the countdown, playback state or selection.
function order(timer, locked) {
  const list = byId('items');
  const key = JSON.stringify([view.operator, timer.items.map(i => [i.title, i.seconds])]);
  if (orderKey !== key) {
    orderKey = key;
    list.replaceChildren(...timer.items.map((item, index) => {
      const li = document.createElement('li');
      const row = document.createElement(view.operator ? 'button' : 'div');
      const number = document.createElement('small');
      const length = document.createElement('small');
      number.textContent = index + 1;
      length.textContent = item.seconds ? formatDuration(item.seconds) : 'Untimed';
      row.append(number, item.title, length);
      if (view.operator) row.setAttribute('aria-label', 'Item ' + (index + 1) + ', ' + item.title + ', ' + length.textContent);
      if (view.operator) row.onclick = () => {
        if (index !== state.timer.index) connection.command({ action: 'jump', index });
      };
      li.append(row);
      return li;
    }));
  }
  for (const [index, li] of Array.from(list.children).entries()) {
    const row = li.firstChild;
    if (index === timer.index) {
      if (!row.hasAttribute('aria-current')) {
        row.setAttribute('aria-current', 'step');
        if (!list.contains(document.activeElement)) list.scrollTop = li.offsetTop - list.offsetTop - list.clientHeight / 3;
      }
    } else row.removeAttribute('aria-current');
    if (view.operator) {
      row.disabled = locked || !view.can.jump;
      row.setAttribute('aria-disabled', String(index === timer.index || row.disabled));
    }
  }
}

function updateRetry() {
  if (!state.retrying) return text('retry-time', '');
  const seconds = Math.ceil((state.retryAt - performance.now()) / 1000);
  text('retry-time', seconds > 0 ? 'Retrying in ' + seconds + ' s' : 'Checking connection…');
}

function render(next) {
  if (next.phase === 'expired') return signIn(next.message);
  const { timer, busy, message } = next;
  const first = !state?.timer;
  state = next;
  const offline = next.phase === 'offline';
  const online = next.phase === 'online';
  // Keep keyboard focus through short writes. The controller also rejects
  // concurrent commands. Native disabling is for longer interruptions.
  const locked = !online;
  byId('console').setAttribute('aria-busy', String(busy));
  phase(next.phase, offline ? (next.retrying ? 'Reconnecting' : 'Disconnected') :
    !online ? 'Connecting…' : busy ? 'Sending…' : 'Connected');
  show('notice', message);
  const reading = offline && timer ? ' Last kiosk reading at ' + new Date(timer.now).toLocaleTimeString() + '. Controls are unavailable.' : '';
  text('message', message + reading);
  updateRetry();
  show('retry', offline);
  show('dismiss', online);
  byId('logout').disabled = busy;
  show('console', timer);
  for (const dialog of [services, report, edit]) dialog.update(next);
  if (!timer) return;
  view = timerView(timer);
  const { active, operator, can, handoff } = view;
  const { control } = timer;
  show('control', control?.enabled);
  text('holder', !control?.enabled ? '' : control.mine ? 'You have control'
    : control.holder ? control.holder + ' has control' : 'No one has control');
  show('handoff', handoff);
  text('handoff', handoff === 'take' ? 'Take control' : control?.mine ? 'Release control' : 'Release control…');
  byId('handoff').disabled = locked || !handoff;
  const role = { admin: 'Administrator', operator: 'Operator', viewer: 'Viewer · Read only' }[timer.account.role];
  text('account', config.demo ? role : timer.account.username + ' · ' + role);
  text('name', active ? timer.name : 'No service loaded');
  show('choose', operator);
  show('hold', operator && active);
  const details = serviceDetails(timer);
  text('last-action', details.last);
  text('finish', online ? details.finish : '');
  byId('choose').disabled = locked || !can.load;
  byId('history').disabled = locked;
  show('live', active);
  show('idle', !active);
  if (first) byId('name').focus({ preventScroll: true });
  if (!active) {
    text('idle', can.load ? 'Choose a service to preview its plan and load the timer.'
      : handoff === 'take' ? 'Take control to load a service.' : 'The timer will appear when an operator loads a service.');
    text('announcement', 'No service loaded.');
    return;
  }
  text('title', view.title);
  text('position', view.position);
  text('mode', view.mode);
  text('up-next', view.next ? 'Next · ' + view.next : '');
  updateClock();
  order(timer, locked);
  for (const id of ['playback', 'deselect', 'cue-actions']) show(id, operator);
  text('cue', view.cue || 'No cue on screen.');
  byId('cue').classList.toggle('muted', !view.cue);
  text('send', view.cue ? 'Replace cue' : 'Send cue');
  show('clearCue', view.cue);
  text('jump-help', !operator ? '' : timer.hold ? 'Playback is on hold.' : can.jump ? 'Select an item to jump to it.' : '');
  if (!operator) return;
  for (const id of ['previous', 'next', 'duration', 'settings', 'timingMode', 'undo', 'reset', 'clearCue', 'deselect']) {
    byId(id).disabled = locked || !can[id];
  }
  byId('send').disabled = locked || !can.cue;
  byId('play').disabled = locked || !(can.start || can.pause);
  const running = timer.deadline != null;
  text('play-label', running ? 'Pause' : 'Start');
  show('start-icon', !running);
  show('pause-icon', running);
  show('adjustments', timer.timingMode !== 'schedule');
  byId('add').disabled = byId('subtract').disabled = locked || !can.adjust;
  byId('hold').disabled = locked || !(can.hold || can.releaseHold);
  text('hold', timer.hold ? 'Release hold' : 'Emergency hold');
  byId('hold').classList.toggle('engaged', !!timer.hold);
  text('automatic', timer.hold ? (timer.hold.by ? 'Held by ' + timer.hold.by + '. ' : '') +
    'Release the hold to change playback.' : timer.schedule
    ? 'Pausing or jumping takes over from the schedule.' : timer.timingMode === 'schedule'
    ? 'Switch to Full item length in Timing to change the countdown.' : '');
}

byId('console').addEventListener('click', event => {
  if (state?.busy) event.stopPropagation();
}, true);
byId('login').onsubmit = login;
byId('reload').onclick = () => location.reload();
byId('retry').onclick = connection.retry;
byId('dismiss').onclick = connection.dismiss;
byId('history').onclick = report.open;
byId('choose').onclick = services.open;
byId('handoff').onclick = () => {
  const { handoff } = view;
  const { control } = state.timer;
  if (handoff === 'release' && !control.mine &&
      !window.confirm('Release control from ' + control.holder + '? Playback will continue.')) return;
  if (handoff) connection.command({ action: handoff });
};
for (const action of ['timingMode', 'settings', 'reset', 'duration', 'deselect']) byId(action).onclick = edit[action];
byId('send').onclick = edit.cue;
byId('hold').onclick = () => state.timer.hold ? edit.releaseHold() : connection.command({ action: 'hold' });
byId('play').onclick = () => connection.command({ action: view.can.pause ? 'pause' : 'start' });
byId('previous').onclick = () => connection.command({ action: 'jump', index: state.timer.index - 1 });
byId('next').onclick = () => connection.command({ action: 'jump', index: view.nextIndex });
for (const action of ['undo', 'clearCue']) byId(action).onclick = () => connection.command({ action });
for (const [id, seconds] of [['add', 30], ['subtract', -30]]) {
  byId(id).onclick = () => connection.command({ action: 'adjust', seconds });
}
window.addEventListener('online', connection.resume);
window.addEventListener('pageshow', event => { if (event.persisted) connection.resume(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) connection.resume(); });
setInterval(() => {
  if (!state || document.hidden) return;
  if (state.phase === 'online') updateClock();
  if (state.retrying) updateRetry();
}, 200);

try {
  config = await request('/remote.json');
  text('kiosk', config.demo ? 'Sample kiosk · Demo' : config.address);
  text('destination', config.demo ? 'Try the controls with a sample service. Changes stay on this computer.' : config.address);
  if (config.demo) {
    text('signin-title', 'Try Service Timer');
    text('enter', 'Run as operator');
    show('credentials', false);
    byId('username').required = byId('password').required = false;
    show('watch', true);
  }
  if (config.setupRequired) {
    text('signin-title', 'Set up the kiosk first');
    text('login-error', 'Create an administrator on the kiosk or scan its setup code with the Service Timer phone app. Then try again.');
    show('reload', true);
    phase('signed-out', 'Setup required');
  } else {
    show('login', true);
    phase('signed-out', config.demo ? 'Demo' : 'Signed out');
  }
} catch (error) {
  text('signin-title', 'Connection failed');
  text('destination', error.message);
  phase('offline', 'Disconnected');
  show('reload', true);
}
