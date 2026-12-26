import { timerView, parseDuration, validCue, timeChoices } from './timer.mjs';

// Keep the displayed context for the whole edit. A new snapshot must never
// silently retarget an open form at another item, service or undo action.
export function createEditor({ dialog, command }) {
  const document = dialog.ownerDocument;
  const find = id => dialog.querySelector('#' + id);
  const fields = find('fields'), submit = find('apply'), error = find('edit-error');
  let state, draft;

  function update(next) {
    state = next;
    if (!draft || !dialog.open) return;
    const { timer, phase, busy } = state;
    if (!timer || !timerView(timer).operator) return close();
    if (draft.sending && phase === 'online' && !busy) return;
    const changed = timer.revision !== draft.revision || timer.index !== draft.index;
    const blocked = phase !== 'online' ? state.message || 'Waiting for the kiosk.'
      : timer.control?.revision !== draft.controlRevision ? 'Control changed. Close this dialog and check who has control.'
      : changed ? 'The timer changed. Close this dialog and check the current item.' : '';
    submit.disabled = !!(busy || blocked || draft.sending);
    const message = blocked || draft.failure;
    if (error.textContent !== message) error.textContent = message;
  }

  function close() {
    draft = null;
    fields.replaceChildren();
    if (dialog.open) dialog.close();
  }
  dialog.onclose = () => { if (!dialog.open) close(); };
  find('cancel').onclick = close;

  function open(action, title, help, label, setup) {
    if (state.phase !== 'online' || state.busy || !timerView(state.timer).can[action]) return;
    const { revision, index } = state.timer;
    find('edit-title').textContent = title;
    find('help').textContent = help;
    fields.replaceChildren();
    submit.textContent = label;
    draft = { revision, index, controlRevision: state.timer.control?.revision,
      failure: '', read: setup ? setup(state.timer) : () => ({ action }) };
    dialog.showModal();
    update(state);
    fields.querySelector('input,select,textarea')?.focus();
  }

  function field(tag, text, choices = []) {
    const label = document.createElement('label');
    const input = document.createElement(tag);
    label.textContent = text;
    label.htmlFor = input.id = 'field-' + fields.childElementCount;
    input.setAttribute('aria-describedby', 'help edit-error');
    for (const { id, label } of choices) {
      const option = document.createElement('option');
      option.textContent = label;
      option.value = id;
      input.add(option);
    }
    input.oninput = () => {
      input.setCustomValidity('');
      draft.failure = '';
      update(state);
    };
    fields.append(label, input);
    return input;
  }

  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (!draft || !dialog.open || submit.disabled) return;
    const current = draft;
    const body = current.read();
    if (!body) return;
    if (body.action === 'timingMode' && !state.timer.schedule && body.mode === state.timer.timingMode &&
        (!body.timeId || body.timeId === state.timer.planTimeId)) return close();
    current.sending = submit.disabled = true;
    const done = await command(body, current.revision, current.index);
    if (draft !== current) return;
    if (done) return close();
    current.sending = false;
    current.failure = state.message || 'Check the timer and try again.';
    update(state);
  };

  return {
    update, close,
    duration() {
      open('duration', 'Set remaining time', 'Enter seconds, minutes:seconds or hours:minutes:seconds, up to 24 hours.', 'Set time', () => {
        const input = field('input', 'Time remaining');
        input.placeholder = '5:00';
        input.required = true;
        return () => {
          const seconds = parseDuration(input.value);
          if (seconds !== null) return { action: 'duration', seconds };
          input.setCustomValidity('Use a time from 0 to 24:00:00, such as 5:00 for five minutes.');
          input.reportValidity();
        };
      });
    },
    cue() {
      open('cue', 'Send stage cue', 'The message appears on the kiosk screen until cleared or replaced.', 'Send cue', timer => {
        const input = field('textarea', 'Message (up to 180 characters)');
        input.rows = 4;
        input.value = timer.cue?.text || '';
        input.required = true;
        return () => {
          if (validCue(input.value)) return { action: 'cue', text: input.value.trim() };
          input.setCustomValidity('Enter a message of 1 to 180 characters.');
          input.reportValidity();
        };
      });
    },
    settings() {
      open('settings', 'Display settings', 'Choose when the timer warns that time is low.', 'Save settings', timer => {
        const warning = field('input', 'Warning in seconds (0–3600)');
        Object.assign(warning, { type: 'number', min: 0, max: 3600, required: true, value: timer.warning ?? 60 });
        const next = field('input', 'Show the next item');
        next.type = 'checkbox';
        next.checked = timer.showNext !== false;
        return () => ({ action: 'settings', seconds: warning.valueAsNumber, showNext: next.checked });
      });
    },
    timingMode() {
      open('timingMode', 'Timing', 'Full item length runs each item manually. End item on time keeps scheduled deadlines with manual steps. Follow scheduled time moves between timed items automatically.', 'Apply timing', timer => {
        const choices = [{ id: 'duration', label: 'Full item length' }];
        if (timerView(timer).can.schedule) choices.push({ id: 'schedule', label: 'End item on time' },
          { id: 'auto', label: 'Follow scheduled time' });
        const mode = field('select', 'Countdown mode', choices);
        const time = field('select', 'Published start time', timeChoices(timer));
        if (choices.length > 1) {
          mode.value = timer.schedule ? 'auto' : timer.timingMode;
          if (timer.planTimeId) time.value = timer.planTimeId;
        } else {
          find('help').textContent = 'Only full item length is available. Scheduling needs a published time and a timed item.';
        }
        mode.onchange = () => {
          time.hidden = time.previousElementSibling.hidden = mode.value === 'duration';
          time.required = !time.hidden;
        };
        mode.onchange();
        return () => mode.value === 'auto' ? { action: 'schedule', timeId: time.value }
          : { action: 'timingMode', mode: mode.value, ...(!time.hidden && { timeId: time.value }) };
      });
    },
    deselect() {
      open('deselect', 'End service?', 'This ends “' + state.timer.name + '” for everyone and returns the kiosk to its idle screen. You can still view the service report.', 'End service');
    },
    releaseHold() {
      open('releaseHold', 'Release emergency hold?', 'The timer will stay paused until someone starts it.', 'Release hold');
    },
    reset() {
      open('reset', 'Reset item?', 'This pauses “' + timerView(state.timer).title + '” and restores its planned countdown.', 'Reset item');
    },
  };
}
