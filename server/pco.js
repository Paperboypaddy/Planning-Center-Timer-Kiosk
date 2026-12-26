'use strict';

// Optional integration with the Planning Center Services v2 API so the control
// panel can pull upcoming plans straight from the church's account instead of
// typing IDs by hand. Everything here is read-only; we never create/modify
// anything in Planning Center.
//
// Auth: a PCO personal access token ("Bearer <token>") or an OAuth2
// application credential ("<app_id>:<secret>", sent as Basic auth).
// The base URL and endpoints below are from the official OpenAPI description
// (2018-11-01 version) served at /services/v2/open_api/2018-11-01.

// The base URL and endpoints below are from the official OpenAPI description
// (2018-11-01 version) served at /services/v2/open_api/2018-11-01.
const PCO_API_BASE = () => process.env.KIOSK_PCO_API_BASE || 'https://api.planningcenteronline.com/services/v2';

class PcoError extends Error {
  constructor(message, { status = 0, code = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'PcoError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// The embedded kiosk runtimes have neither Buffer nor btoa. Basic auth
// uses standard padded base64 of the UTF-8 bytes of the saved key.
function basicKey(key) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = encodeURIComponent(key).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes.charCodeAt(i) << 16) | (bytes.charCodeAt(i + 1) << 8) | bytes.charCodeAt(i + 2);
    encoded += alphabet[block >> 18] + alphabet[(block >> 12) & 63];
    encoded += i + 1 < bytes.length ? alphabet[(block >> 6) & 63] : '=';
    encoded += i + 2 < bytes.length ? alphabet[block & 63] : '=';
  }
  return encoded;
}

function authHeaders(apiKey) {
  const headers = {
    Accept: 'application/vnd.api+json',
    'User-Agent': 'planningcenter-timer-kiosk (https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk)',
  };
  if (!apiKey) return headers;
  if (apiKey.includes(':')) {
    headers.Authorization = `Basic ${basicKey(apiKey)}`;
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function pcoFetch(path, { apiKey, signal } = {}) {
  // Embedded hosts may finish an in-flight request after the operator's
  // deadline. Neither use its result nor start another page in that case.
  function checkDeadline() {
    if (signal?.aborted) throw new PcoError('Planning Center took too long to answer. Try again.', { code: 'timeout' });
  }
  checkDeadline();
  let res;
  try {
    res = await fetch(`${PCO_API_BASE()}${path}`, { headers: authHeaders(apiKey), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    checkDeadline();
    throw new PcoError(`Planning Center API unreachable: ${err.message}`, { code: 'unreachable' });
  }
  checkDeadline();
  if (res.status === 401 || res.status === 403) {
    throw new PcoError('Planning Center rejected the API key (401/403)', { status: res.status, code: 'unauthorized' });
  }
  if (res.status === 429) {
    throw new PcoError('Planning Center rate limit reached (429); try again in a moment', {
      status: res.status,
      code: 'rate_limited',
      retryAfter: Number(res.headers.get('retry-after')) || null,
    });
  }
  if (!res.ok) {
    throw new PcoError(`Planning Center API error (HTTP ${res.status})`, { status: res.status });
  }
  // All the Services endpoints used here return collections. An empty list
  // is valid, but a missing one must not look like a plan with no times or
  // an empty folder. Missing item attributes would become a zero-length cue.
  const page = await res.json();
  if (!Array.isArray(page?.data) || page.data.some(row =>
    !row?.attributes || typeof row.attributes !== 'object' || Array.isArray(row.attributes))) {
    throw new PcoError('Planning Center returned an incomplete list. Try again.', { code: 'invalid_response' });
  }
  return page;
}

// The API can return fewer rows than requested. Follow its offset, and
// reject a stalled page instead of importing duplicate or missing rows.
function nextOffset(page, offset) {
  if (!page.meta?.next) return null;
  const next = Number(page.meta.next.offset ?? offset + page.data.length);
  if (!page.data.length || !Number.isSafeInteger(next) || next <= offset) {
    throw new PcoError('Unable to read the next Planning Center page');
  }
  return next;
}

// Catalogue results are bounded for browsing. A loaded plan needs every
// item and time, or the schedule and its fingerprint would be incomplete.
const PLAN_PAGE_LIMIT = 100;
async function pagingGet(path, { apiKey, signal, pageSize = 100, complete = false } = {}) {
  const items = [];
  let offset = 0;
  const maxPages = complete ? PLAN_PAGE_LIMIT : 3;
  for (let page = 0; page < maxPages; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const data = await pcoFetch(`${path}${sep}per_page=${pageSize}&offset=${offset}`, { apiKey, signal });
    items.push(...data.data);
    offset = nextOffset(data, offset);
    if (offset === null) return items;
  }
  if (complete) throw new PcoError('Unable to read the full Planning Center list', { code: 'invalid_response' });
  return items;
}

// Build the catalog the importer UI browses: Service Folders -> Service Types
// -> upcoming plans, plus an "Unfiled" bucket for service types that are not
// in any folder. Plans are ordered by sort date; archived/deleted service
// types are excluded. This maps the PCO hierarchy so the operator can segment
// picks by folder and service type instead of one flat list.
async function listPlanGroups({ apiKey, signal } = {}) {
  // PCO omits relationship linkage unless include= is requested; without
  // service_types every plan collapses into the Unfiled bucket.
  const [folders, types] = await Promise.all([
    pagingGet('/folders?order=name&include=service_types', { apiKey, signal }),
    pagingGet('/service_types', { apiKey, signal }),
  ]);

  const typeById = new Map(types.map((t) => [t.id, t]));
  const isActive = (t) => {
    const a = t.attributes || {};
    return !a.archived_at && !a.deleted_at;
  };
  const typeName = (t) => (t.attributes && t.attributes.name) || 'Service';

  // Linux starts a native thread per request. Limit concurrent lookups and
  // stop taking more service types as soon as the catalogue fails.
  const activeTypes = types.filter(isActive);
  const plansByType = new Map();
  async function readType(type) {
    const typePlans = await pagingGet(`/service_types/${type.id}/plans?filter=future&order=sort_date`, {
      apiKey,
      signal,
    });
    plansByType.set(type.id, typePlans.map((plan) => {
      const attrs = plan.attributes || {};
      return {
        id: plan.id,
        serviceTypeId: type.id,
        serviceTypeName: typeName(type),
        sortDate: attrs.sort_date || null,
        shortDates: attrs.short_dates || null,
        dates: attrs.dates || null,
        title: attrs.title || '',
      };
    }));
  }
  let next = 0;
  async function worker() {
    try {
      while (next < activeTypes.length) await readType(activeTypes[next++]);
    } catch (error) {
      next = activeTypes.length;
      throw error;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, activeTypes.length) }, worker));

  const assigned = new Set();
  const groups = [];

  for (const folder of folders) {
    const folderId = folder.id;
    const folderName = (folder.attributes && folder.attributes.name) || 'Folder';
    const typeIds = ((folder.relationships && folder.relationships.service_types && folder.relationships.service_types.data) || [])
      .map((r) => r.id);
    const serviceTypes = [];
    for (const typeId of typeIds) {
      const type = typeById.get(typeId);
      if (!type || !isActive(type)) continue;
      assigned.add(typeId);
      const plans = (plansByType.get(typeId) || []).map((p) => ({ ...p, folderName }));
      if (plans.length) serviceTypes.push({ id: typeId, name: typeName(type), plans });
    }
    if (serviceTypes.length) groups.push({ id: `folder_${folderId}`, name: folderName, isFolder: true, serviceTypes });
  }

  // Service types that belong to no folder, or to a folder we dropped.
  const unfiled = [];
  for (const type of activeTypes) {
    if (assigned.has(type.id)) continue;
    const plans = plansByType.get(type.id) || [];
    if (plans.length) unfiled.push({ id: type.id, name: typeName(type), plans });
  }
  if (unfiled.length) groups.push({ id: 'unfiled', name: 'Unfiled', isFolder: false, serviceTypes: unfiled });

  return groups;
}

// Flat list of upcoming plans ordered by sort date (used by the import
// action). Includes folderName on each plan so names/context survive.
async function listPlans(opts = {}) {
  const groups = await listPlanGroups(opts);
  return groups
    .flatMap((g) => g.serviceTypes.flatMap((st) => st.plans))
    .sort((a, b) => String(a.sortDate).localeCompare(String(b.sortDate)));
}

// Service + rehearsal times for one plan (used by the auto-on scheduler).
async function listPlanTimes(planId, serviceTypeId, { apiKey, signal } = {}) {
  const data = await pagingGet(`/service_types/${serviceTypeId}/plans/${planId}/plan_times`, { apiKey, signal, complete: true });
  return data.map((t) => {
    const a = t.attributes || {};
    return { id: t.id, timeType: a.time_type || null, startsAt: a.starts_at || null };
  });
}

// Find which service type a plan belongs to (searches each service type's
// plans). Used to backfill serviceTypeId for manually-added services.
async function resolveServiceTypeId(planId, { apiKey, signal } = {}) {
  const types = await pagingGet('/service_types', { apiKey, signal });
  for (const type of types) {
    const found = await pagingGet(
      `/service_types/${type.id}/plans?where[id]=${encodeURIComponent(planId)}`,
      { apiKey, signal, pageSize: 1 }
    );
    if (found.some(plan => plan.id === planId)) return type.id;
  }
  return null;
}

async function listItems(plan, type, opts) {
  const rows = [];
  const exclusions = new Map();
  let offset = 0;
  for (let pageNumber = 1; ; pageNumber++) {
    const page = await pcoFetch(`/service_types/${type}/plans/${plan}/items?include=item_times&per_page=100&offset=${offset}`, opts);
    // A service order can span 100 pages. Let the rest of each response
    // (notes, descriptions, relationships, etc.) go before the next fetch.
    for (const row of page.data) {
      const a = row.attributes || {};
      if (a.item_type === 'header') continue;
      const item = { title: a.title || 'Untitled', seconds: Math.max(0, Number(a.length) || 0) };
      if (row.id != null) item.id = String(row.id);
      if (a.service_position === 'pre') item.pre = true;
      if (a.service_position === 'post') item.post = true;
      rows.push({ id: row.id, sequence: a.sequence, item });
    }
    for (const time of page.included || []) {
      if (time.type !== 'ItemTime' || !time.attributes.exclude) continue;
      const id = time.relationships.item.data.id;
      if (!exclusions.has(id)) exclusions.set(id, []);
      exclusions.get(id).push(time.relationships.plan_time.data.id);
    }
    offset = nextOffset(page, offset);
    if (offset === null) break;
    if (pageNumber >= PLAN_PAGE_LIMIT) throw new PcoError('Unable to read the full service order');
  }
  // The plan fingerprint should be stable if only the included records move.
  for (const ids of exclusions.values()) ids.sort();
  // Included times can refer to items from other pages.
  return rows.sort((a, b) => a.sequence - b.sequence).map(({ id, item }) => {
    const excluded = exclusions.get(id);
    if (excluded) item.excluded = excluded;
    return item;
  });
}

module.exports = { listItems, PcoError, listPlans, listPlanGroups, listPlanTimes, resolveServiceTypeId };
