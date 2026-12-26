'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const picker = import('../web/services.mjs');

const service = { id: 'abc', name: 'Sunday <morning>' };
const plan = { ...service, planHash: 'reviewed', items: [
  { title: 'Opening', seconds: 125 }, { title: 'Note', seconds: 0 },
] };
const timer = { revision: 'first', account: { role: 'operator' }, now: 1000 };
const online = { phase: 'online', busy: false, timer };

// Exercise the dialog handlers with the few DOM operations they use.
async function setup({ request, command = async () => true } = {}) {
  const nodes = {};
  const makeNode = () => ({
    children: [], focus() {}, replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); },
  });
  const dialog = {
    ownerDocument: { createElement: makeNode },
    querySelector: key => nodes[key] ||= makeNode(),
    setAttribute() {}, open: false, showModal() { this.open = true; },
    close() { this.open = false; this.onclose(); },
  };
  const saved = { services: [service] };
  const { createServices } = await picker;
  const ui = createServices({
    dialog, command, expire: () => ui.update({ phase: 'expired' }),
    request: request || (async path => path === '/api/state' ? saved : plan),
  });
  ui.update(online);
  nodes.select.value = service.id;
  return { ...ui, dialog, nodes, preview: nodes['#preview-service'], load: nodes['#load-service'] };
}

test('a saved service loads only after review, with the reviewed hash and revision', async () => {
  const calls = [];
  const ui = await setup({ command: async (...args) => { calls.push(args); return true; } });
  await ui.open();
  assert.equal(ui.nodes.select.children[0].textContent, service.name);
  assert.equal(ui.load.hidden, true);
  await ui.preview.onclick();
  assert.deepEqual(ui.nodes.ol.children.map(item => item.textContent), ['Opening · 02:05', 'Note · Untimed']);
  assert.equal(ui.load.textContent, 'Load service');
  assert.deepEqual(calls, []);
  await Promise.all([ui.load.onclick(), ui.load.onclick()]);
  assert.deepEqual(calls, [[{ action: 'load', id: service.id, planHash: 'reviewed' }, 'first']]);
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.nodes.ol.children.length, 0);
});

test('a handoff closes a service review even if playback stays unchanged', async () => {
  const ui = await setup();
  await ui.open();
  await ui.preview.onclick();
  assert.equal(ui.load.hidden, false);
  ui.update({ ...online, timer: { ...timer, control: { enabled: true, mine: false } } });
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.nodes.ol.children.length, 0);
  await ui.open();
  assert.equal(ui.dialog.open, false);
});

test('review explains replacement and expires when another remote changes playback', async () => {
  const ui = await setup({ request: async path => path === '/api/state'
    ? { services: [service] } : { ...plan, changed: true, loaded: true } });
  const active = { ...timer, ...service, items: plan.items, index: 0, remaining: 125000 };
  ui.update({ ...online, timer: active });
  await ui.open();
  await ui.preview.onclick();
  assert.match(ui.nodes['#comparison'].textContent, /changes/);
  assert.match(ui.nodes['#replacement'].textContent, /end “Sunday <morning>”/);
  assert.equal(ui.load.textContent, 'Replace timer');
  ui.update({ ...online, phase: 'offline' });
  assert.equal(ui.load.disabled, true);
  ui.update({ ...online, timer: { ...active, revision: 'second' } });
  assert.equal(ui.load.hidden, true);
  assert.match(ui.nodes['[role=alert]'].textContent, /timer changed/);
  assert.equal(ui.preview.disabled, false);
  ui.update({ ...online, timer: { ...active, hold: { by: 'Booth' } } });
  assert.equal(ui.preview.disabled, true);
  assert.match(ui.nodes['[role=alert]'].textContent, /emergency hold/);
  ui.update({ ...online, timer: { ...timer, account: { role: 'viewer' } } });
  await ui.open();
  assert.equal(ui.dialog.open, false);
});

test('changing selection or closing drops late previews, including outdated sign-in errors', async () => {
  let complete, fail, signal;
  const ui = await setup({ request: async (path, body, options) => {
    if (path === '/api/state') return { services: [service] };
    assert.deepEqual(body, { id: service.id });
    signal = options.signal;
    return new Promise((resolve, reject) => { complete = resolve; fail = reject; });
  } });
  await ui.open();
  const first = ui.preview.onclick();
  ui.nodes.select.onchange();
  assert.equal(signal.aborted, true);
  complete(plan);
  await first;
  assert.equal(ui.load.hidden, true);
  const second = ui.preview.onclick();
  ui.dialog.close();
  assert.equal(signal.aborted, true);
  await ui.open();
  fail(Object.assign(new Error(), { status: 401 }));
  await second;
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.nodes['#review'].hidden, true);
});

test('empty list, retry, missing plan hash and session expiry have distinct recovery paths', async () => {
  let result = { services: [] };
  const ui = await setup({ request: async () => {
    if (result instanceof Error) throw result;
    return result;
  } });
  await ui.open();
  assert.match(ui.nodes['[role=status]'].textContent, /No saved services/);
  assert.equal(ui.preview.hidden, true);
  result = { services: [service] };
  await ui.nodes['#refresh-services'].onclick();
  result = { ...plan, planHash: null };
  await ui.preview.onclick();
  assert.match(ui.nodes['[role=alert]'].textContent, /Refresh/);
  assert.equal(ui.load.hidden, true);
  result = Object.assign(new Error(), { status: 401 });
  await ui.preview.onclick();
  assert.equal(ui.dialog.open, false);
});

test('a refused load requires a new preview and never repeats automatically', async () => {
  const message = 'Plan changed. Review it again.';
  const ui = await setup({ command: async () => {
    ui.update({ ...online, message });
    return false;
  } });
  await ui.open();
  await ui.preview.onclick();
  await ui.load.onclick();
  ui.update(online);
  assert.equal(ui.load.hidden, true);
  assert.equal(ui.preview.hidden, false);
  assert.equal(ui.nodes['[role=alert]'].textContent, message);
});

const upcoming = { groups: [{ name: 'Weekend', serviceTypes: [{ name: 'Sunday', plans: [
  { id: '10', shortDates: 'Jan 4', existing: true },
  { id: '11', shortDates: 'Jan 11', title: 'Winter' },
] }] }] };

test('an explicit import selects the saved plan and requires review before changing the timer', async () => {
  for (const alreadySaved of [false, true]) {
    const saved = { ...service, serviceId: '11' };
    let imported = false;
    const calls = [];
    const ui = await setup({ request: async (path, body) => {
      calls.push(path);
      switch (path) {
        case '/api/state': return { services: imported ? [saved] : [] };
        case '/api/pco/plans': return upcoming;
        case '/api/pco/import':
          assert.deepEqual(body, { planIds: ['11'] });
          imported = true;
          return alreadySaved ? { created: [], skipped: [{ id: '11', reason: 'already exists' }] }
            : { created: [saved], skipped: [] };
        case '/api/timer/plan': return plan;
      }
    } });
    await ui.open();
    assert.deepEqual(calls, ['/api/state']);
    await ui.nodes['#browse-plans'].onclick();
    const folder = ui.nodes.select.children[0];
    assert.equal(folder.label, 'Weekend');
    assert.deepEqual(folder.children.map(item => item.textContent), ['Sunday · Jan 11 · Winter']);
    ui.nodes.select.value = folder.children[0].value;
    assert.equal(ui.preview.hidden, true);
    await Promise.all([ui.nodes['#import-plan'].onclick(), ui.nodes['#import-plan'].onclick()]);
    assert.deepEqual(calls, ['/api/state', '/api/pco/plans', '/api/pco/import', '/api/state']);
    assert.equal(ui.load.hidden, true);
    assert.equal(ui.nodes['#import-plan'].hidden, true);
    assert.equal(ui.nodes.select.children[0].selected, true);
    assert.equal(ui.preview.hidden, false);
    ui.nodes.select.value = saved.id;
    await ui.preview.onclick();
    assert.equal(ui.load.hidden, false);
  }
});

test('Planning Center sign-in, empty listings and removed plans keep the kiosk session', async () => {
  let available = false;
  let connected = false;
  const ui = await setup({ request: async path => {
    if (path === '/api/state') return { services: [service] };
    if (!connected) throw Object.assign(new Error(), { status: 401, code: 'unauthorized' });
    if (path === '/api/pco/plans') return available ? upcoming : { groups: [] };
    return { created: [], skipped: [{ id: '11', reason: 'not found' }] };
  } });
  await ui.open();
  await ui.nodes['#browse-plans'].onclick();
  assert.equal(ui.dialog.open, true);
  assert.match(ui.nodes['[role=alert]'].textContent, /reconnect Planning Center/);
  connected = true;
  await ui.nodes['#refresh-services'].onclick();
  assert.match(ui.nodes['[role=status]'].textContent, /No new upcoming plans/);
  assert.equal(ui.nodes['#import-plan'].hidden, true);
  available = true;
  await ui.nodes['#refresh-services'].onclick();
  ui.nodes.select.value = '11';
  await ui.nodes['#import-plan'].onclick();
  assert.match(ui.nodes['[role=alert]'].textContent, /no longer available/);
  assert.equal(ui.load.hidden, true);
  ui.nodes.select.onchange();
  assert.equal(ui.nodes['[role=alert]'].textContent, '');
  await ui.nodes['#browse-plans'].onclick();
  assert.equal(ui.preview.hidden, false);
});

test('incomplete kiosk replies never enable a partial plan or report a successful import', async () => {
  let result = {};
  const ui = await setup({ request: async () => result });
  await ui.open();
  assert.match(ui.nodes['[role=alert]'].textContent, /saved services/);
  result = { services: [service] };
  await ui.nodes['#refresh-services'].onclick();
  result = { ...plan, items: [plan.items[0], null] };
  await ui.preview.onclick();
  assert.equal(ui.nodes.ol.children.length, 0);
  assert.equal(ui.load.hidden, true);
  result = { groups: [{}] };
  await ui.nodes['#browse-plans'].onclick();
  assert.match(ui.nodes['[role=alert]'].textContent, /upcoming plans/);
  result = upcoming;
  await ui.nodes['#refresh-services'].onclick();
  ui.nodes.select.value = '11';
  result = {};
  await ui.nodes['#import-plan'].onclick();
  assert.match(ui.nodes['[role=alert]'].textContent, /Import unconfirmed/);
  assert.equal(ui.preview.hidden, true);
});
