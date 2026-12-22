'use strict';
const tv = new URLSearchParams(location.search).has('tv');
document.body.classList.toggle('tv', tv);
const el = id => document.getElementById(id);
let state, received, busy = false, polling = false, epoch = 0;
const format = seconds => {
  const n = Math.abs(seconds);
  const pad = x => String(x).padStart(2, '0');
  return (seconds < 0 ? '+' : '') + (n >= 3600 ? Math.floor(n / 3600) + ':' : '') +
    pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60);
};

function tick() {
  if (!state?.items) return;
  const running = state.deadline != null;
  const ms = running ? state.deadline - state.now - (performance.now() - received) : state.remaining;
  const value = format(Math.ceil(ms / 1000));
  el('clock').textContent = value;
  el('phase').textContent = (running ? '' : 'Paused ') + (ms < 0 ? 'Over time' : '');
  document.querySelector('section').className =
    (ms < 0 ? 'over' : ms <= state.warning * 1000 ? 'warn' : '') + (value.length > 6 ? ' long' : '');
}

function update(data) {
  const changed = state?.revision !== data.revision || state?.index !== data.index;
  state = data;
  received = performance.now();
  if (!changed) return;
  if (!data.items) {
    if (!document.querySelector('article').hidden || tv && el('clock').textContent !== '--:--') location.reload();
    return;
  }
  const { index, items, deadline } = data;
  if (!tv && !new URLSearchParams(location.search).has('service') && !el('service').dataset.edited && el('service').options.length) el('service').value = data.id;
  el('plan').textContent = data.name;
  el('title').textContent = items[index]?.title ?? (items[0].pre ? 'Pre-service starts in' : 'Service starts in');
  el('up').textContent = data.showNext && items[index + 1] ? 'Next Â· ' + items[index + 1].title : '';
  tick();
  if (tv) return;
  document.querySelector('article').hidden = false;
  el('prev').disabled = index <= 0;
  el('next').disabled = index === items.length - 1;
  el('reset').disabled = index < 0;
  el('play').textContent = deadline == null ? 'Start' : 'Pause';
  el('warning').value = data.warning;
  el('showNext').checked = data.showNext;
  el('mode').textContent = !data.canSchedule ? 'Reload the plan to import scheduled times.' :
    data.schedule ? 'Following the clock. Pause, adjust or jump to take manual control.' :
    'Manual control. Choose a start to follow the clock automatically. Untimed items are skipped.';
  el('order').replaceChildren(...items.map((item, i) => {
    const button = document.createElement('button');
    const at = data.starts ? new Date(data.starts[i]).toLocaleTimeString() + ' · ' : '';
    button.textContent = at + (item.pre ? 'Pre-service · ' : '') + item.title;
    const time = document.createElement('span');
    time.textContent = item.seconds ? format(item.seconds) : 'Untimed';
    button.append(time);
    if (i === index) button.className = 'current';
    button.onclick = () => command('jump', { index: i });
    return button;
  }));
  el('times').replaceChildren(...data.times.map(t => {
    const button = document.createElement('button');
    const when = new Date(t.startsAt).toLocaleString();
    button.textContent = (data.schedule && data.schedule === t.id ? 'Following ' : 'Follow ') + t.timeType + ' · ' + when;
    if (data.schedule === t.id) button.className = 'current';
    button.disabled = !data.canSchedule || data.schedule === t.id;
    button.onclick = () => {
      if (confirm('Switch to automatic timing for ' + when + '? This replaces the current countdown.')) {
        command('schedule', { timeId:t.id });
      }
    };
    return button;
  }));
}

async function request(path, body) {
  const response = await fetch('/api/' + path, {
    cache: 'no-store', signal: AbortSignal.timeout(body ? 30000 : 4000),
    ...(body && { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) })
  });
  if (response.status === 401) location.replace('/');
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Request failed');
  return data;
}

async function command(action, args) {
  if (busy || !state) return;
  busy = true;
  epoch++;
  el('message').textContent = action === 'load' ? 'Loading serviceâ€¦' : '';
  try {
    update(await request('timer', { action, revision:state.revision, indexAtClick:state.index, ...args }));
    if (!state.connected) el('message').textContent = 'TV disconnected';
  } catch (err) {
    el('message').textContent = err.message;
  } finally { busy = false; }
}

async function poll() {
  if (busy || polling) return;
  const stamp = epoch;
  polling = true;
  try {
    const data = await request('timer');
    if (stamp !== epoch) return;
    update(data);
    if (el('message').textContent === 'Reconnectingâ€¦') el('message').textContent = '';
  } catch {
    if (stamp === epoch) el('message').textContent = 'Reconnectingâ€¦';
  } finally { polling = false; }
}

if (!tv) {
  request('state').then(({ services }) => {
    for (const s of services) el('service').add(new Option(s.name, s.id));
    const requested = new URLSearchParams(location.search).get('service') || state?.id;
    if (services.some(s => s.id === requested)) el('service').value = requested;
    if (!services.length) el('message').textContent = 'Import a service in the kiosk panel first.';
  }).catch(err => el('message').textContent = err.message);
  el('service').onchange = () => { el('service').dataset.edited = '1'; };
  el('load').onclick = () => {
    if (!state?.items || confirm('Replace the current timer with a fresh plan?')) command('load', { id:el('service').value });
  };
  el('play').onclick = () => command(state.deadline == null ? 'start' : 'pause');
  el('prev').onclick = () => command('jump', { index:state.index - 1 });
  el('next').onclick = () => command('jump', { index:state.index + 1 });
  el('minus').onclick = () => command('adjust', { seconds:-60 });
  el('plus').onclick = () => command('adjust', { seconds:60 });
  el('settings').onclick = () => command('settings', { seconds:el('warning').valueAsNumber, showNext:el('showNext').checked });
  for (const action of ['reset','display']) el(action).onclick = () => command(action);
}
poll();
setInterval(poll, 750);
setInterval(tick, 100);
