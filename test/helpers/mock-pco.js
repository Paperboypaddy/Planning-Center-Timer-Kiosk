'use strict';

const http = require('http');
const { URL } = require('url');

// A small fake of the Planning Center Services v2 API (the subset the kiosk
// uses), for exercising server/pco.js and the /api/pco/* endpoints.
//
// Behavior is configurable:
//   requiredAuth  - if set, reject requests unless the Authorization header
//                   matches ("Bearer <token>" or "Basic <b64(app_id:secret)>")
//   rateLimited   - always answer 429
//   catalog       - supply custom service types, folders and plans with their own items and times
//   schedule - optional plans keyed by id, each with startsAt, items and optional rehearsalAt
//   intercept(req, res, url) - return true to supply a custom reply for this request
function startMockPco({ requiredAuth, rateLimited = false, catalog, items = [{ title: 'Welcome', length: 60 }], schedule, intercept } = {}) {
  const serviceTypes = catalog?.serviceTypes || [
    { id: '10', name: schedule ? 'Main hall' : 'Sunday 9am', sequence: 0 },
    { id: '20', name: schedule ? 'Choir' : 'Wednesday Night', sequence: 1 },
    { id: '30', name: 'Archived Type', sequence: 2, archived_at: '2020-01-01T00:00:00Z' },
    { id: '40', name: 'Unfiled Service', sequence: 3 },
  ];

  // Service Folders -> the service types inside them (via relationships).
  const folders = catalog?.folders || [
    { id: 'f1', name: 'Weekend', serviceTypeIds: ['10'] },
    { id: 'f2', name: 'Midweek', serviceTypeIds: ['20'] },
  ];

  const plansByType = catalog?.plansByType || {
    10: [
      { id: '90197325', sort_date: '2026-08-09T09:00:00-05:00', short_dates: 'Aug 9, 9:00 AM', title: '' },
      { id: '90197331', sort_date: '2026-08-16T09:00:00-05:00', short_dates: 'Aug 16, 9:00 AM', title: 'Series 2' },
    ],
    20: [
      { id: '90211110', sort_date: '2026-08-12T19:00:00-05:00', short_dates: 'Aug 12, 7:00 PM', title: '' },
    ],
    30: [],
    40: [
      { id: '90444444', sort_date: '2026-08-22T10:00:00-05:00', short_dates: 'Aug 22, 10:00 AM', title: '' },
    ],
  };

  const planTimesByPlan = {
    '90197325': [
      { id: 't1', time_type: 'rehearsal', starts_at: '2026-08-08T18:00:00-05:00' },
      { id: 't2', time_type: 'service', starts_at: '2026-08-09T09:00:00-05:00' },
    ],
    '90211110': [
      { id: 't3', time_type: 'service', starts_at: '2026-08-12T19:00:00-05:00' },
    ],
  };

  // The standalone fixture starts near the current clock. The unit tests
  // keep their fixed dates so they can assert exact times and ordering.
  const orders = { '90197325': items };
  if (schedule) {
    for (const plan of Object.values(plansByType).flat()) {
      const { startsAt, items, rehearsalAt } = schedule[plan.id];
      orders[plan.id] = items;
      plan.sort_date = startsAt;
      plan.short_dates = new Date(startsAt).toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });
      const times = [{ id: plan.id + '1', time_type: 'service', starts_at: startsAt }];
      if (rehearsalAt) times.unshift({ id: plan.id + '0', time_type: 'rehearsal', starts_at: rehearsalAt });
      planTimesByPlan[plan.id] = times;
    }
  }

  const requestedPaths = [];

  const server = http.createServer((req, res) => {
    requestedPaths.push(req.url);
    const url = new URL(req.url, 'http://localhost');

    if (rateLimited) {
      res.statusCode = 429;
      res.setHeader('retry-after', '10');
      res.end('rate limited');
      return;
    }

    if (requiredAuth) {
      const auth = req.headers.authorization || '';
      const expected = requiredAuth.includes(':')
        ? `Basic ${Buffer.from(requiredAuth).toString('base64')}`
        : `Bearer ${requiredAuth}`;
      if (auth !== expected) {
        res.statusCode = 401;
        res.end('unauthorized');
        return;
      }
    }

    if (intercept?.(req, res, url)) return;

    const api = (body) => {
      res.setHeader('Content-Type', 'application/vnd.api+json');
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/services/v2') return api({ data: { attributes: { name: 'Example Church' } } });

    if (url.pathname === '/services/v2/folders') {
      // Mirror real PCO: service_types linkage only appears when include=service_types.
      const include = String(url.searchParams.get('include') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const withTypes = include.includes('service_types');
      const data = folders.map(({ id, name, serviceTypeIds }) => {
        const relationships = {};
        if (withTypes) {
          relationships.service_types = {
            data: serviceTypeIds.map((sid) => ({ type: 'ServiceType', id: sid })),
          };
        }
        return { type: 'Folder', id, attributes: { name }, relationships };
      });
      return api({ data, meta: { total_count: data.length } });
    }

    if (url.pathname === '/services/v2/service_types') {
      const data = serviceTypes
        .filter((t) => !t.archived_at)
        .map(({ id, name, sequence }) => ({ type: 'ServiceType', id, attributes: { name, sequence } }));
      return api({ data, meta: { total_count: data.length } });
    }

    const m = /^\/services\/v2\/service_types\/([^/]+)\/plans$/.exec(url.pathname);
    if (m) {
      let plans = (plansByType[m[1]] || []).map((p) => ({
        type: 'Plan',
        id: p.id,
        attributes: { sort_date: p.sort_date, short_dates: p.short_dates, title: p.title },
      }));
      const whereId = url.searchParams.get('where[id]');
      if (whereId) plans = plans.filter((p) => p.id === whereId);
      return api({ data: plans, meta: { total_count: plans.length } });
    }

    const pm = /^\/services\/v2\/service_types\/([^/]+)\/plans\/([^/]+)\/(items|plan_times)$/.exec(url.pathname);
    const plan = pm && plansByType[pm[1]]?.find(entry => entry.id === pm[2]);
    if (pm?.[3] === 'items') {
      const order = catalog ? plan?.items : plan && orders[plan.id];
      if (order) return api({ data: order.map((item, i) => ({ id: String(i + 1), attributes: { sequence: i + 1, ...item } })) });
    }
    if (pm?.[3] === 'plan_times') {
      const times = ((catalog ? plan?.times : planTimesByPlan[pm[2]]) || []).map((t) => ({
        type: 'PlanTime',
        id: t.id,
        attributes: { time_type: t.time_type, starts_at: t.starts_at },
      }));
      return api({ data: times, meta: { total_count: times.length } });
    }

    res.statusCode = 404;
    res.end('not found');
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        server,
        requestedPaths,
        close: () => new Promise((res) => {
          server.close(res);
          // The client throws on e.g. 429 without reading the error body.
          // Don't wait for keep-alive timeouts after the test is finished.
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

module.exports = { startMockPco };
