'use strict';

// Helpers shared by the kiosk screen and the settings pages.
(() => {
  async function api(path, body, { method = body ? 'POST' : 'GET', timeout = body ? 30000 : 8000 } = {}) {
    const response = await fetch('/api/' + path, {
      method, cache: 'no-store', signal: AbortSignal.timeout(timeout),
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(data.error || 'The kiosk could not complete this request.'), { status: response.status, code: data.code });
    }
    return data;
  }

  function clock(ms) {
    const seconds = Math.ceil(ms / 1000);
    const n = Math.abs(seconds);
    const pad = value => String(value).padStart(2, '0');
    return (seconds < 0 ? '+' : '') + (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60);
  }

  // Build elements without ever parsing server text as HTML.
  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.flat().filter(child => child != null && child !== false));
    return node;
  }

  // Sign in with the browser on this computer. Planning Center returns to the
  // kiosk's own callback, so the page only waits for the connection to appear.
  let attempt = 0;
  function cancelSignIn() { attempt++; }
  async function signIn({ onWaiting = () => {} } = {}) {
    const current = ++attempt;
    // Opened before any await, or the browser treats it as an unwanted popup.
    const desktop = navigator.userAgent.includes('Electron');
    sessionStorage.setItem('kiosk-sign-in', '1');
    const popup = desktop ? null : window.open('about:blank', 'planning-center', 'popup,width=520,height=760');
    try {
      const { url, expiresAt } = await api('pco/oauth/start', {});
      if (desktop) window.open(url);
      else if (popup) popup.location = url;
      else { location.assign(url); return false; }
      onWaiting();
      while (Date.now() < expiresAt && current === attempt) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        const status = await api('pco/status').catch(() => null);
        if (status?.connected) return true;
        if (popup?.closed) {
          // The callback may have finished just before its window closed.
          await new Promise(resolve => setTimeout(resolve, 1500));
          if ((await api('pco/status').catch(() => null))?.connected) return true;
          throw new Error('Sign-in was closed before it finished.');
        }
      }
      if (current !== attempt) return false;
      throw new Error('Sign-in timed out. Try again.');
    } finally {
      sessionStorage.removeItem('kiosk-sign-in');
      if (popup && !popup.closed) popup.close();
    }
  }

  // Upcoming plans, newest list from Planning Center. Choosing one saves it
  // and loads it on every screen.
  async function plans() {
    const { groups } = await api('pco/plans', undefined, { timeout: 30000 });
    return groups.flatMap(group => group.serviceTypes.flatMap(type => type.plans.map(plan => ({
      ...plan, group: type.name || plan.serviceTypeName, when: plan.shortDates || plan.sortDate || '',
    }))));
  }
  async function loadPlan(plan) {
    let service = (await api('state')).services.find(item => item.serviceId === plan.id);
    service ||= (await api('pco/import', { planIds: [plan.id] })).created[0];
    if (!service) throw new Error('This plan is no longer available.');
    return loadService(service.id);
  }
  async function loadService(id) {
    const { revision } = await api('timer');
    return api('timer', { action: 'load', id, revision });
  }

  window.ServiceTimer = { api, clock, el, signIn, cancelSignIn, plans, loadPlan, loadService };
})();
