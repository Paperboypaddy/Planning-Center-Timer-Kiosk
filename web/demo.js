'use strict';

// Exercise the same host and role checks as a phone without a real account,
// physical screen or upstream connection. Only this initializer uses local().
const { randomUUID } = require('node:crypto');
const { createKiosk } = require('../test/helpers/kiosk');
const { startMockPco } = require('../test/helpers/mock-pco');

// Pick the dates once per demo. The schedule should be close enough to try
// automatic playback, and the plan hash must stay the same through a review.
function sampleCatalog() {
  const minute = 60000;
  const start = Math.ceil(Date.now() / minute) * minute + 2 * minute;
  const shortDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function plan(id, offset, title, items) {
    const date = new Date(start + offset * minute);
    return { id, title, items, sort_date: date.toISOString(), short_dates: shortDate.format(date),
      times: [{ id: id + '1', time_type: 'service', starts_at: date.toISOString() }] };
  }
  return {
    serviceTypes: [{ id: '10', name: 'Worship service' }, { id: '20', name: 'Youth gathering' }],
    folders: [{ id: '1', name: 'Main hall', serviceTypeIds: ['10'] }, { id: '2', name: 'Chapel', serviceTypeIds: ['20'] }],
    plansByType: {
      10: [
        plan('90197325', 0, 'Community service', [
          { title: 'Welcome and announcements', length: 180 },
          { title: 'Opening song', length: 240 },
          { title: 'Reading', length: 120 },
          { title: 'Message', length: 1200 },
          { title: 'Closing song', length: 300 },
        ]),
        plan('90197331', 60, 'Prayer and reflection', [
          { title: 'Prelude', length: 120, service_position: 'pre' },
          { title: 'Welcome', length: 60 },
          { title: 'Guided prayer', length: 480 },
          { title: 'Silent reflection', length: 180 },
          { title: 'Closing blessing', length: 90 },
        ]),
      ],
      20: [
        plan('90211110', 10, 'Small groups', [
          { title: 'Group welcome', length: 120 },
          { title: 'Music', length: 300 },
          { title: 'Break into small groups', length: 0 },
          { title: 'Discussion', length: 900 },
          { title: 'Wrap up', length: 120 },
        ]),
      ],
    },
  };
}

async function demoKiosk() {
  const mock = await startMockPco({ catalog: sampleCatalog(), requiredAuth: 'synthetic-access' });
  try {
    const kiosk = createKiosk({ pcoBase: 'http://127.0.0.1:' + mock.port + '/services/v2' }).boot();
    const password = randomUUID();
    async function post(path, body) {
      const { status, data } = await kiosk.local(path, body);
      if (status !== 200) throw new Error('Could not prepare sample service');
      return data;
    }
    await post('auth/setup', { username: 'Demo', password });
    for (const role of ['viewer', 'operator']) await post('operators', { username: role, role, password });
    const { url } = await post('pco/oauth/start', {});
    await post('pco/oauth/finish', { code: 'synthetic', state: new URL(url).searchParams.get('state') });
    const { created } = await post('pco/import', { planIds: ['90197325'] });
    const { data } = await kiosk.local('timer');
    await post('timer', { action: 'load', id: created[0].id, revision: data.revision });
    return {
      address: 'Sample kiosk', demo: true, close: mock.close,
      dispatch(message) {
        const username = message.body?.role === 'viewer' ? 'viewer' : 'operator';
        const body = message.path === '/api/auth/login' ? { username, password } : message.body;
        return kiosk.dispatch({ ...message, body, peer: '192.0.2.33' });
      },
    };
  } catch (error) {
    await mock.close();
    throw error;
  }
}

module.exports = { demoKiosk };
