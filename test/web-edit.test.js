'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const timer = {
  revision: 'first', index: 0, account: { role: 'operator' }, name: 'Morning',
  items: [{ title: 'Opening', seconds: 90 }, { title: 'Welcome', seconds: 120 }],
  timingMode: 'duration', remaining: 90000, canSchedule: true, capabilities: { timingModes: 1 },
  times: [{ id: 'early', startsAt: '2026-10-01T09:00:00Z' }], planTimeId: 'early',
};

async function editor(command) {
  const { createEditor } = await import('../web/edit.mjs');
  const nodes = {}, inputs = [], sent = [];
  const dialog = {
    ownerDocument: {
      createElement(tag) {
        return { tag, setAttribute() {}, setCustomValidity(text) { this.invalid = text; }, reportValidity() {},
          add(option) { this.value ??= option.value; } };
      },
    },
    open: false, showModal() { this.open = true; }, close() { this.open = false; this.onclose(); },
    querySelector(key) { return nodes[key] ||= {}; },
  };
  nodes['#fields'] = {
    get childElementCount() { return inputs.length * 2; },
    replaceChildren() { inputs.length = 0; },
    append(label, input) { input.previousElementSibling = label; inputs.push(input); },
    querySelector() {},
  };
  const ui = createEditor({ dialog, command: async (...args) => {
    sent.push(args);
    return command ? command() : true;
  } });
  const change = (changes = {}, phase = 'online') => ui.update({ timer: { ...timer, ...changes }, phase });
  change();
  return { ...ui, dialog, inputs, sent, change, error: nodes['#edit-error'],
    submit: () => nodes.form.onsubmit({ preventDefault() {} }) };
}

test('a confirmation follows neither a scheduled transition nor a new revision', async () => {
  const ui = await editor();
  ui.reset();
  ui.change({ index: 1 });
  await ui.submit();
  assert.match(ui.error.textContent, /timer changed/);
  ui.close();
  ui.deselect();
  ui.change({ index: 1, revision: 'new' });
  await ui.submit();
  assert.deepEqual(ui.sent, []);
  ui.change({ account: { role: 'viewer' } });
  assert.equal(ui.dialog.open, false);
  ui.deselect();
  assert.equal(ui.dialog.open, false);
});

test('an open confirmation expires on a handoff even when playback has not changed', async () => {
  const ui = await editor();
  const control = { enabled: true, mine: true, revision: 'mine', holder: 'Pat' };
  ui.change({ control });
  ui.deselect();
  ui.change({ control: { ...control, mine: false, revision: 'theirs' } });
  await ui.submit();
  ui.change({ control: { ...control, revision: 'mine-again' } });
  await ui.submit();
  assert.deepEqual(ui.sent, []);
  assert.match(ui.error.textContent, /control changed/i);
});

test('edit preserves a draft during interruption and suppresses double submits', async () => {
  let finish;
  const ui = await editor(() => new Promise(resolve => { finish = resolve; }));
  ui.duration();
  const [input] = ui.inputs;
  input.value = '3:64';
  await ui.submit();
  assert.ok(input.invalid);
  input.value = '3:45';
  input.oninput();
  assert.equal(input.invalid, '');
  ui.change({}, 'offline');
  await ui.submit();
  assert.deepEqual(ui.sent, []);
  ui.change();
  const sending = ui.submit();
  await ui.submit();
  assert.deepEqual(ui.sent, [[{ action: 'duration', seconds: 225 }, 'first', 0]]);
  ui.close();
  ui.settings();
  finish(true);
  await sending;
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.inputs[1].checked, true);
});

test('timing choices submit only deliberate mode changes and include the selected start', async () => {
  const ui = await editor();
  ui.timingMode();
  assert.equal(ui.inputs[1].hidden, true);
  await ui.submit();
  assert.equal(ui.sent.length, 0);
  for (const mode of ['schedule', 'auto']) {
    ui.timingMode();
    ui.inputs[0].value = mode;
    ui.inputs[0].onchange();
    assert.ok(ui.inputs[1].required);
    await ui.submit();
  }
  assert.deepEqual(ui.sent.map(([body]) => body), [
    { action: 'timingMode', mode: 'schedule', timeId: 'early' },
    { action: 'schedule', timeId: 'early' },
  ]);
});

test('hold permits cues, display changes and release without enabling a reset', async () => {
  const ui = await editor();
  ui.change({ hold: { by: 'Operator' } });
  ui.reset();
  assert.equal(ui.dialog.open, false);
  ui.cue();
  ui.inputs[0].value = '   ';
  await ui.submit();
  assert.ok(ui.inputs[0].invalid);
  ui.inputs[0].value = ' Please wait ';
  ui.inputs[0].oninput();
  await ui.submit();
  ui.settings();
  ui.inputs[0].valueAsNumber = 45;
  ui.inputs[1].checked = false;
  await ui.submit();
  ui.releaseHold();
  await ui.submit();
  assert.deepEqual(ui.sent.map(([body]) => body), [
    { action: 'cue', text: 'Please wait' },
    { action: 'settings', seconds: 45, showNext: false },
    { action: 'releaseHold' },
  ]);
});
