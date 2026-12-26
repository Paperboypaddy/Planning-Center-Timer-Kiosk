'use strict';

// Fictional service plans available only within the explicitly selected TV demo.
const startsAt = new Date(Date.now() + 120000).toISOString();
function fixture({ url, method }) {
  const path = url.split('?')[0];
  const base = 'https://api.planningcenteronline.com/services/v2';
  if (method !== 'GET' || !path.startsWith(base)) return { status: 403, body: '{}', headers: {} };
  const relative = path.slice(base.length);
  let data;
  switch (relative) {
    case '': data = { id: '1', type: 'Organization', attributes: { name: 'Demo auditorium' } }; break;
    case '/folders': data = []; break;
    case '/service_types': data = [{ id: '1', attributes: { name: 'Demo service' } }]; break;
    case '/service_types/1/plans': data = [{ id: '12', attributes: { title: 'Sample Sunday service', short_dates: 'Sample plan' } }, { id: '13', attributes: { title: 'Sample rehearsal', short_dates: 'Practice plan' } }]; break;
    case '/service_types/1/plans/12/items':
    case '/service_types/1/plans/13/items': data = [
      { id: '1', attributes: { title: 'Welcome', sequence: 1, length: 60 } },
      { id: '2', attributes: { title: 'Announcements', sequence: 2, length: 120 } },
      { id: '3', attributes: { title: 'Message', sequence: 3, length: 300 } },
      { id: '4', attributes: { title: 'Closing', sequence: 4, length: 90 } },
    ]; break;
    case '/service_types/1/plans/12/plan_times':
    case '/service_types/1/plans/13/plan_times': data = [{ id: '1', attributes: { starts_at: startsAt, time_type: 'service' } }]; break;
    default: return { status: 404, body: '{}', headers: {} };
  }
  return { status: 200, body: JSON.stringify({ data }), headers: {} };
}
module.exports = { fixture };
