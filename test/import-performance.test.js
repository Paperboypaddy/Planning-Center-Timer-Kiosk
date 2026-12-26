'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pco = require('../server/pco');
const { mountPlanningCenter } = require('../server/host-routes');

test('trimmed order pages retain stable sequence and exclusions from other pages', async t => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  const row = (id, sequence, fields) => ({
    id, attributes: { sequence, title: id, length: '60', description: 'unused', ...fields },
  });
  const exclude = (item, time) => ({
    type: 'ItemTime', attributes: { exclude: true },
    relationships: { item: { data: { id: item } }, plan_time: { data: { id: time } } },
  });
  const pages = [
    {
      data: [row('A', 2), row('Heading', 1, { item_type: 'header' }), row('Last', 3, { service_position: 'post' })],
      included: [exclude('B', 'am')], meta: { next: { offset: 3 } },
    },
    {
      data: [row('B', 2, { length: -1 }), row('Intro', 1, { title: '', service_position: 'pre' })],
      included: [exclude('A', 'pm'), exclude('B', 'pm')],
    },
  ];
  global.fetch = async () => ({ ok: true, status: 200, json: async () => pages.shift() });
  assert.deepEqual(await pco.listItems('1', '2'), [
    { id: 'Intro', title: 'Untitled', seconds: 60, pre: true },
    { id: 'A', title: 'A', seconds: 60, excluded: ['pm'] },
    { id: 'B', title: 'B', seconds: 0, excluded: ['am', 'pm'] },
    { id: 'Last', title: 'Last', seconds: 60, post: true },
  ]);
  assert.equal(pages.length, 0);
});

test('selection preserves first catalog match, caller order and skip reasons', async t => {
  const routes = {};
  const existing = { id: 'old', serviceId: '4' };
  let saved;
  const original = pco.listPlanGroups;
  t.after(() => { pco.listPlanGroups = original; });
  const type = (serviceTypeId, ids) => ({ plans: ids.map(id => ({ id, serviceTypeId, serviceTypeName: 'Morning' })) });
  const groups = [{ serviceTypes: [type('a', ['1', '3'])] }, { serviceTypes: [type('b', ['1', '2'])] }];
  pco.listPlanGroups = async () => groups;
  mountPlanningCenter({
    get() {}, delete() {}, post(path, handler) { routes[path] = handler; },
  }, {
    setup: { connectionVersion: () => 0 },
    credential: async () => 'fixture', signal() {}, newId: () => 'generated',
    services: { list: () => [existing], save: value => { saved = value; } },
  });
  let reply;
  await routes['/api/pco/import']({ body: { planIds: [2, '1', '4', '2', 5, 3] } },
    { set() {}, json(value) { reply = value; } });
  assert.deepEqual(reply.created.map(s => [s.serviceId, s.serviceTypeId]), [['2', 'b'], ['1', 'a'], ['3', 'a']]);
  assert.deepEqual(reply.skipped, [{ id: '4', reason: 'already exists' }, { id: '5', reason: 'not found' }]);
  assert.deepEqual(saved, [existing, ...reply.created]);
});
