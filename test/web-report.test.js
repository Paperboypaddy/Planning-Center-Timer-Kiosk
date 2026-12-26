'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeRun, report } = require('../server/timer-history');

const online = { phase: 'online', timer: { account: { role: 'viewer' } } };
const plan = { id: 'service', name: 'Morning', planTimeId: 'early', order: [
  { title: '<Welcome>', seconds: 60 },
  { title: 'Later service only', seconds: 120, excluded: ['early'] },
] };
function sample(time, ended = false) {
  const run = makeRun(plan, time, true);
  run.items[0].actualMs = 61700;
  return report(run, plan, time + 70000, ended ? 'deselect' : null);
}

async function setup(request) {
  const nodes = {};
  const makeNode = tag => ({
    tag, children: [], setAttribute(name, value) { this[name] = value; }, append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
  });
  const dialog = {
    ownerDocument: { createElement: makeNode },
    querySelector: key => nodes[key] ||= makeNode(key),
    setAttribute() {}, open: false, showModal() { this.open = true; },
    close() { this.open = false; this.onclose(); },
  };
  const { createReport } = await import('../web/report.mjs');
  const ui = createReport({ dialog, request, expire: () => ui.update({ phase: 'expired' }) });
  ui.update(online);
  return { ...ui, dialog, nodes, refresh: nodes['#refresh-report'] };
}

test('viewers can compare item and total times, with exclusions and a stable selection on refresh', async () => {
  const active = sample(100000);
  const prior = sample(0, true);
  const history = { active, runs: [prior] };
  const ui = await setup(async (path, body) => {
    assert.equal(path, '/api/timer/history');
    assert.equal(body, undefined);
    return history;
  });
  await ui.open();
  const { select, tbody, tfoot, caption } = ui.nodes;
  assert.match(select.children[0].textContent, /Current/);
  assert.match(caption.textContent, /Morning .*Partial record/);
  assert.equal(tbody.children[0].children[1]['data-label'], 'Planned');
  assert.equal(tbody.children[0].children[2]['data-label'], 'Actual');
  const cells = row => row.children.map(cell => cell.textContent);
  assert.deepEqual(tbody.children.map(cells), [['<Welcome>', '01:00', '01:02'], ['Later service only', '00:00', '00:00']]);
  assert.equal(tbody.children[0].children[0].scope, 'row');
  assert.deepEqual(cells(tfoot.children[0]), ['Total', '01:00', '01:02']);
  select.value = prior.id;
  select.onchange();
  assert.match(caption.textContent, /Ended/);
  history.runs.unshift(sample(75000, true));
  await ui.refresh.onclick();
  assert.equal(select.value, prior.id);
  assert.match(caption.textContent, /Ended/);
  ui.close();
  assert.equal(tbody.children.length, 0);
});

test('report handles empty history, disconnect, retry and session expiry for operators', async () => {
  let result = { active: null, runs: [] };
  const ui = await setup(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  ui.update({ ...online, timer: { account: { role: 'operator' } } });
  await ui.open();
  assert.match(ui.nodes['[role=status]'].textContent, /No services/);
  assert.equal(ui.nodes['#report-data'].hidden, true);
  ui.update({ phase: 'offline' });
  assert.equal(ui.refresh.disabled, true);
  ui.update(online);
  assert.equal(ui.refresh.disabled, false);
  result = new Error('Connection lost');
  await ui.refresh.onclick();
  assert.equal(ui.nodes['[role=alert]'].textContent, result.message);
  result = { active: null, runs: [sample(0, true)] };
  await ui.refresh.onclick();
  assert.equal(ui.nodes['[role=alert]'].textContent, '');
  assert.equal(ui.nodes['#report-data'].hidden, false);
  result = { runs: [{ id: 'invalid', items: [] }] };
  await ui.refresh.onclick();
  assert.match(ui.nodes['[role=alert]'].textContent, /Refresh/);
  assert.equal(ui.nodes.tbody.children.length, 2);
  result = Object.assign(new Error(), { status: 401 });
  await ui.refresh.onclick();
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.nodes.select.children.length, 0);
});

test('closing the report cancels the request and discards late results', async () => {
  let resolve, signal;
  const ui = await setup((path, body, options) => {
    signal = options.signal;
    return new Promise(done => { resolve = done; });
  });
  const reading = ui.open();
  ui.dialog.close();
  assert.equal(signal.aborted, true);
  resolve({ active: sample(0), runs: [] });
  await reading;
  assert.equal(ui.nodes.select.children.length, 0);
});
