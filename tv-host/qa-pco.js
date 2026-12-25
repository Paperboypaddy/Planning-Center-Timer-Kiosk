'use strict';

// Invoked only when a debug native build explicitly supplies its QA flag.
// This is intentionally synthetic and makes no request to Planning Center.
const { CLIENT_ID } = require('../server/kiosk-setup');
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const encode = text => { // Plain letters only.
  let bits = '';
  for (const char of text) bits += char.charCodeAt(0).toString(2).padStart(8, '0');
  return bits.match(/.{1,6}/g).map(part => ALPHABET[parseInt(part.padEnd(6, '0'), 2)]).join('');
};
// What Planning Center returns for the sign-in that `verifier` started.
// `challenge` is SHA-256 as base64url text.
function idToken(verifier, challenge, claims = {}) {
  return ['{"alg":"RS256"}', JSON.stringify({ iss: 'https://api.planningcenteronline.com', aud: CLIENT_ID, sub: '501',
    name: 'Sam Example', organization_id: 77, organization_name: 'Synthetic church', nonce: challenge(`nonce.${verifier}`),
    exp: Math.floor(Date.now() / 1000) + 3600, ...claims }), 'signature'].map(encode).join('.');
}
const fixtureStart = new Date(Date.now() - 30000).toISOString();
function fixture({ url, body }) {
  const path = url.split('?')[0].split('https://api.planningcenteronline.com')[1];
  let output;
  if (path === '/oauth/token' && (body.includes('code=fixture-code&') || body.includes('grant_type=refresh_token'))) {
    const verifier = /(?:^|&)code_verifier=([^&]+)/.exec(body)?.[1];
    output = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 7200,
      ...(verifier && { id_token: idToken(verifier, text => require('./native-bridge').call('challenge', { text })) }) };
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
module.exports = { fixture, idToken };
