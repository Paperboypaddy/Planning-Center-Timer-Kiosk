// Match the phone console. The kiosk supplies the item, clock and schedule.
// Only interpolate the current deadline between successful snapshots.
const pad = n => String(n).padStart(2, '0');

export function formatDuration(seconds) {
  const n = Math.floor(Math.abs(seconds));
  const hours = Math.floor(n / 3600);
  return (seconds < 0 ? '+' : '') + (hours ? hours + ':' : '') +
    pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60);
}

function spokenDuration(seconds) {
  const units = [[Math.floor(seconds / 3600), 'hour'], [Math.floor(seconds / 60) % 60, 'minute'], [seconds % 60, 'second']];
  return units.filter(([n]) => n).map(([n, unit]) => n + ' ' + unit + (n === 1 ? '' : 's')).join(', ') || '0 seconds';
}

// Accept whole seconds, m:ss or h:mm:ss up to the kiosk's 24 hour limit.
export function parseDuration(input) {
  const value = input.trim();
  if (!/^\d+(?::[0-5]\d){0,2}$/.test(value)) return null;
  const seconds = value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds <= 86400 ? seconds : null;
}

export function validCue(text) {
  const length = Array.from(text.trim()).length;
  return length > 0 && length <= 180;
}

const localTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function validTime(time) {
  return time.id && Number.isFinite(Date.parse(time.startsAt));
}

export function timeChoices(timer) {
  return (timer.times || []).filter(validTime).map(({ id, timeType, startsAt }) => ({
    id, label: [localTime.format(Date.parse(startsAt)), timeType].filter(Boolean).join(' · '),
  }));
}

// Ownership belongs to this tab's session, even for two identical account names.
export function handoffAction(timer) {
  const { control, account } = timer || {};
  if (!control?.enabled || !control.revision || !['operator', 'admin'].includes(account?.role)) return null;
  if (control.mine) return 'release';
  if (control.holder == null) return 'take';
  return account.role === 'admin' ? 'release' : null;
}

export function timerView(timer, elapsedMs = 0) {
  const { items = [], index, account, deadline, schedule, hold } = timer || {};
  const active = items.length > 0;
  const operator = account?.role === 'admin' || account?.role === 'operator';
  const running = deadline != null;
  const anchored = timer?.timingMode === 'schedule';
  const inControl = operator && (!timer.control?.enabled || timer.control.mine === true);
  const handoff = handoffAction(timer);
  const editable = active && inControl;
  const playback = editable && !hold;
  const cue = timer?.cue?.text || '';
  // Automatic playback advances through timed items only. A manual operator
  // can still choose an untimed note directly from the order.
  let nextIndex = active ? index + 1 : -1;
  if (schedule) while (items[nextIndex]?.seconds === 0) nextIndex++;
  if (nextIndex >= items.length) nextIndex = -1;
  const can = {
    load: inControl && !hold, deselect: playback,
    start: playback && !running, pause: playback && running,
    previous: playback && index > 0, next: playback && nextIndex >= 0, jump: playback,
    reset: playback && index >= 0, undo: playback && !!timer.canUndo,
    adjust: playback && !anchored, duration: playback && !anchored && index >= 0,
    hold: active && operator && !hold, releaseHold: editable && !!hold,
    cue: editable, clearCue: editable && !!cue, settings: editable,
    timingMode: playback && timer.capabilities?.timingModes === 1,
    schedule: playback && !!timer.canSchedule && !!timer.times?.some(validTime) && items.some(item => item.seconds > 0),
  };
  if (!active) return { active, operator, can, handoff };

  const remainingMs = running ? deadline - timer.now - Math.max(0, elapsedMs) : timer.remaining;
  const seconds = Math.ceil(remainingMs / 1000);
  const overtime = remainingMs < 0;
  const low = remainingMs <= (timer.warning ?? 60) * 1000;
  const state = schedule ? 'Scheduled' : running ? 'Running' : 'Paused';
  const before = items[0].pre ? 'Pre-service starts in' : 'Service starts in';
  return {
    active, operator, can, handoff, cue, remainingMs,
    title: index < 0 ? before : items[index].title,
    position: index < 0 ? '' : 'Item ' + (index + 1) + ' of ' + items.length,
    nextIndex, next: timer.showNext === false ? '' : items[nextIndex]?.title || '',
    mode: schedule ? 'Automatic schedule' : anchored ? 'End item on time' : 'Full item length',
    status: hold ? 'Emergency hold · Stand by' : state + (overtime ? ' · Overtime' : low ? ' · Time low' : ''),
    tone: hold || overtime ? 'danger' : low ? 'warning' : 'normal',
    clock: formatDuration(seconds),
    spoken: spokenDuration(Math.abs(seconds)) + (overtime ? ' overtime' : ' remaining'),
  };
}

const actionNames = {
  load: 'Loaded service', start: 'Started timer', pause: 'Paused timer', jump: 'Changed item',
  reset: 'Reset item', adjust: 'Adjusted countdown', duration: 'Set remaining time',
  timingMode: 'Changed timing', schedule: 'Started automatic schedule', settings: 'Changed display settings',
  cue: 'Sent cue', clearCue: 'Cleared cue', undo: 'Undid change', hold: 'Emergency hold', releaseHold: 'Released hold',
};
const clockTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const calendarTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function timestamp(at, now) {
  if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return '';
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  return (today ? clockTime : calendarTime).format(at);
}

// Use the kiosk's forecast. It knows about exclusions, holds and pre-service items.
export function serviceDetails({ lastAction, now, variance }) {
  let last = '', finish = '';
  if (lastAction?.actor?.username) {
    const action = Object.hasOwn(actionNames, lastAction.action) ? actionNames[lastAction.action] : 'Timer updated';
    last = [action, lastAction.actor.username, timestamp(lastAction.at, now)].filter(Boolean).join(' · ');
  }
  const time = timestamp(variance?.predictedFinishAt, now);
  if (time && Number.isFinite(variance.varianceMs)) {
    const seconds = Math.round(Math.abs(variance.varianceMs) / 1000);
    const drift = seconds ? formatDuration(seconds) + (variance.varianceMs > 0 ? ' behind' : ' ahead') : 'On schedule';
    finish = 'Estimated finish ' + time + ' · ' + drift;
  }
  return { last, finish };
}
