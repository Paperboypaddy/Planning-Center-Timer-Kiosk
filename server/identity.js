'use strict';

// Reads who signed in from a Planning Center ID token. The token comes straight
// from Planning Center's token endpoint over HTTPS, so its signature needs no
// separate check (OpenID Connect Core 3.1.3.7). Plain JavaScript, because the TV
// runtimes have neither Buffer nor atob.
const ISSUER = 'https://api.planningcenteronline.com';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function decode(text) {
  let bits = 0, count = 0, escaped = '';
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error('Invalid token text');
    bits = (bits << 6 | value) & 0xffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      escaped += '%' + (bits >> count & 255).toString(16).padStart(2, '0');
    }
  }
  return decodeURIComponent(escaped);
}

const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

/** Returns null unless the token was made for this app and this sign-in. */
function readIdentity(token, { clientId, nonce, now }) {
  let claims;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || token.length > 8192) return null;
    claims = JSON.parse(decode(parts[1]));
  } catch { return null; }
  if (claims?.iss !== ISSUER || claims.aud !== clientId || claims.nonce !== nonce) return null;
  // Ten minutes of slack for a kiosk whose clock is off.
  if (!(claims.exp * 1000 > now - 600000)) return null;
  const id = String(claims.sub ?? ''), organizationId = String(claims.organization_id ?? '');
  if (!/^\d{1,20}$/.test(id) || !/^\d{1,20}$/.test(organizationId)) return null;
  return { id, organizationId, name: text(claims.name, 80) || 'Planning Center user',
    organizationName: text(claims.organization_name, 120) || null };
}

module.exports = { readIdentity };
