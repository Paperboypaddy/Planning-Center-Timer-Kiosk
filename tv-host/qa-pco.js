'use strict';

// Invoked only when a debug native build explicitly supplies its QA flag.
// This is intentionally synthetic and makes no request to Planning Center.
const fixtureStart = new Date(Date.now() - 30000).toISOString();
function fixture({ url, body }) {
  const path = url.split('?')[0].split('https://api.planningcenteronline.com')[1];
  let output;
  if (path === '/oauth/token' && (body.includes('code=fixture-code&') || body.includes('grant_type=refresh_token'))) {
    output = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 7200 };
  } else if (path === '/oauth/revoke') output = {};
  else if (path === '/services/v2') output = { data: { id:'1', type:'Organization', attributes:{ name:'Synthetic church' } } };
  else if (path === '/services/v2/folders') output = { data: [] };
  else if (path === '/services/v2/service_types') output = { data: [{ id:'1', attributes:{ name:'Sunday service' } }] };
  else if (path === '/services/v2/service_types/1/plans') output = { data: [{ id:'12', attributes:{ title:'Synthetic service', short_dates:'Preview' } }] };
  else if (path === '/services/v2/service_types/1/plans/12/items') output = { data: [
    { id:'1', attributes:{ title:'Welcome', sequence:1, length:60 } },
    { id:'2', attributes:{ title:'Message', sequence:2, length:300 } },
    { id:'3', attributes:{ title:'Closing', sequence:3, length:90 } },
  ] };
  else if (path === '/services/v2/service_types/1/plans/12/plan_times') output = { data: [{ id:'1', attributes:{ starts_at:fixtureStart, time_type:'service' } }] };
  else return { status: 400, body: '{}', headers: {} };
  return { status: 200, body: JSON.stringify(output), headers: {} };
}
module.exports = { fixture };
