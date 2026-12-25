'use strict';

const { randomUUID } = require('node:crypto');
const { cronFromTime } = require('./cron');

const text = value => typeof value === 'string' && value ? value : null;

// Reads a config file from any older kiosk. Anything malformed or retired is
// dropped, so a hand-edited file can never stop the kiosk.
function normalize(data) {
  const from = data && typeof data === 'object' ? data : {};
  const admin = text(from.admin?.username) && text(from.admin.passwordHash)
    ? { username: from.admin.username, role: 'admin', passwordHash: from.admin.passwordHash } : null;
  const names = new Set([admin?.username]);
  const operators = [];
  for (const account of Array.isArray(from.operators) ? from.operators : []) {
    const username = typeof account?.username === 'string' ? account.username.trim() : '';
    if (operators.length >= 100) break;
    if (!username || username.length > 80 || names.has(username) || !text(account.passwordHash) ||
        !['admin', 'operator', 'viewer'].includes(account.role)) continue;
    names.add(username);
    operators.push({ username, passwordHash: account.passwordHash, role: account.role });
  }
  const lead = from.tv?.leadMinutes;
  return {
    admin,
    operators,
    services: (Array.isArray(from.services) ? from.services : [])
      .filter(service => typeof service?.serviceId === 'string' && service.serviceId.trim())
      .map(service => ({
        id: text(service.id) || randomUUID(),
        name: (typeof service.name === 'string' && service.name.trim()) || service.serviceId.trim(),
        serviceId: service.serviceId.trim(),
        serviceTypeId: text(service.serviceTypeId),
      })),
    nativeDisplays: (Array.isArray(from.nativeDisplays) ? from.nativeDisplays : [])
      .filter(d => typeof d?.id === 'string' && typeof d.name === 'string' && typeof d.tokenHash === 'string' && /^[a-f0-9]{64}$/.test(d.tokenHash))
      .slice(0, 20).map(({ id, name, tokenHash }) => ({ id, name, tokenHash })),
    // Name of the connected Planning Center organization. The sign-in itself
    // is stored separately and never in this file.
    organization: text(from.organization)?.slice(0, 200) || null,
    // The church this kiosk belongs to, and who in it connected the kiosk.
    church: /^\d{1,20}$/.test(from.church?.id) ? { id: String(from.church.id),
      admins: Array.isArray(from.church.admins) ? from.church.admins.filter(id => /^\d{1,20}$/.test(id)).map(String).slice(-100) : [] } : null,
    // A key saved by an older release. Used only until someone signs in to
    // Planning Center, which removes it. New keys are never written.
    pco: { apiKey: text(from.pco?.apiKey) },
    // Turn the TV on this long before the next service or rehearsal.
    tv: { autoOn: !!from.tv?.autoOn, leadMinutes: typeof lead === 'number' && lead >= 0 && lead <= 600 ? lead : 30 },
    // A 5-field cron expression, or null. Older files had a daily "HH:MM".
    reboot: { cron: text(from.reboot?.cron) || cronFromTime(from.reboot?.at) },
    update: { includePrereleases: !!from.update?.includePrereleases },
  };
}

module.exports = { normalize };
