'use strict';

(() => {
  const { api, clock, el, signIn, cancelSignIn, plans } = window.ServiceTimer;
  const $ = id => document.getElementById(id);
  const root = document.documentElement;
  if (navigator.userAgent.includes('Electron')) root.classList.add('shell', /Mac/.test(navigator.platform) ? 'mac' : 'windows');

  let state = null;     // /api/state
  let account = null;   // null on the kiosk computer without a session
  let page = null;      // { node, update?(), tick?() }
  let updating = false;

  // --- Small Fluent building blocks ---
  const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, className, onclick: () => attempt(onclick) });
  const label = (title, text) => el('div', { className: 'label' }, title, text && el('div', { className: 'note', textContent: text }));
  const card = (title, text, ...controls) => el('div', { className: 'card' }, label(title, text), el('div', { className: 'controls' }, ...controls));
  const heading = textContent => el('h2', { textContent });
  const field = (title, props, tag = 'input') => el('label', { className: 'field' }, title, el(tag, props));
  const toggle = (name, onchange) => {
    const input = el('input', { type: 'checkbox', className: 'switch', ariaLabel: name });
    input.setAttribute('role', 'switch');
    input.onchange = () => attempt(() => onchange(input.checked));
    return input;
  };
  const view = (title, note, ...content) => el('div', { className: 'page' }, el('h1', { textContent: title }), note && el('p', { className: 'note', textContent: note }), ...content);

  let dismiss;
  function notify(text, error = false) {
    $('info').firstElementChild.textContent = text;
    $('info').className = error ? 'error' : '';
    $('info').hidden = false;
    clearTimeout(dismiss);
    dismiss = setTimeout(() => { $('info').hidden = true; }, error ? 10000 : 4000);
  }
  $('info').lastElementChild.onclick = () => { $('info').hidden = true; };

  async function attempt(action) {
    try { await action(); }
    catch (error) {
      if (error.status === 401 && !updating && state && !state.local) return start();
      notify(error.message, true);
    }
  }

  // Resolves with the form values, or null when cancelled.
  function ask({ title, text, fields = [], confirm = 'OK', submit = async () => {} }) {
    return new Promise(resolve => {
      const dialog = $('dialog');
      const error = el('p', { className: 'error', role: 'alert' });
      const accept = el('button', { className: 'accent', textContent: confirm });
      const form = el('form', {}, el('h2', { textContent: title }), text && el('p', { textContent: text }), ...fields, fields.length ? error : '',
        el('footer', {}, accept, el('button', { type: 'button', textContent: 'Cancel', onclick: () => dialog.close() })));
      let result = null;
      form.onsubmit = async event => {
        event.preventDefault();
        accept.disabled = true;
        const values = Object.fromEntries(new FormData(form));
        try { await submit(values); result = values; dialog.close(); }
        catch (reason) { error.textContent = reason.message; if (!fields.length) { dialog.close(); notify(reason.message, true); } }
        finally { accept.disabled = false; }
      };
      dialog.onclose = () => resolve(result);
      dialog.replaceChildren(form);
      dialog.showModal();
    });
  }

  // --- Timer ---
  let timer = null;
  let received = 0;
  function timerPage() {
    const readOnly = account?.role === 'viewer';
    let busy = false;
    let drawn = '';
    async function command(action, args = {}) {
      if (busy || !timer) return;
      busy = true;
      try { apply(await api('timer', { action, revision: timer.revision, indexAtClick: timer.index, ...args })); }
      finally { busy = false; }
    }
    const picker = el('select', { ariaLabel: 'Saved service' });
    const load = button('Load', async () => {
      if (!picker.value) return;
      if (timer?.items && !await ask({ title: 'Replace the current timer?', text: 'The service loads fresh from Planning Center.', confirm: 'Load' })) return;
      await command('load', { id: picker.value });
    }, 'accent');
    const plan = el('p'), title = el('h2'), time = el('output', { ariaLabel: 'Countdown' }), phase = el('p'), cueText = el('p', { className: 'cue' });
    const now = el('section', { className: 'now' }, plan, title, time, phase, cueText);
    const back = button('Back', () => command('jump', { index: timer.index - 1 }));
    const play = button('Start', () => command(timer.deadline == null ? 'start' : 'pause'), 'accent');
    const next = button('Next', () => command('jump', { index: timer.index + 1 }));
    const hold = button('Emergency hold', async () => {
      if (!timer.hold) return command('hold');
      if (await ask({ title: 'Release the emergency hold?', text: 'The timer stays paused.', confirm: 'Release' })) await command('releaseHold');
    }, 'danger');
    const undo = button('Undo', () => command('undo'));
    const minus = button('−1 min', () => command('adjust', { seconds: -60 }));
    const plus = button('+1 min', () => command('adjust', { seconds: 60 }));
    const reset = button('Reset', () => command('reset'));
    const duration = el('input', { type: 'number', min: 0, max: 86400, placeholder: 'Seconds', ariaLabel: 'Countdown in seconds', style: 'width:110px' });
    const setDuration = button('Set', () => command('duration', { seconds: duration.valueAsNumber }));
    const cue = el('input', { maxLength: 180, placeholder: 'Message for the screens', ariaLabel: 'Stage cue' });
    const send = button('Send', () => command('cue', { text: cue.value }), 'accent');
    const clear = button('Clear', () => command('clearCue'));
    const mode = el('select', { ariaLabel: 'Countdown mode', onchange: () => attempt(async () => {
      const [kind, timeId] = mode.value.split('|');
      const change = kind === 'full' ? ['timingMode', { mode: 'duration' }] : kind === 'end' ? ['timingMode', { mode: 'schedule', timeId }] : ['schedule', { timeId }];
      try { await command(...change); } finally { drawn = ''; update(); }
    }) });
    const variance = el('div', { className: 'note' });
    const warning = el('input', { type: 'number', min: 0, max: 3600, ariaLabel: 'Warning in seconds', style: 'width:90px' });
    const showNext = toggle('Show the next item', () => saveDisplay());
    const saveDisplay = () => command('settings', { seconds: warning.valueAsNumber, showNext: showNext.checked });
    warning.onchange = () => attempt(saveDisplay);
    const order = el('div', { className: 'rows' });
    const last = el('p', { className: 'note' });
    const controls = el('div', { hidden: true },
      el('div', { className: 'transport' }, back, play, next, hold, undo),
      card('Adjust this item', 'Changes only the current countdown.', minus, plus, reset, duration, setDuration),
      card('Stage cue', 'Shown under the countdown on every screen.', cue, send, clear),
      el('div', { className: 'card' }, el('div', { className: 'label' }, 'Countdown mode', variance), el('div', { className: 'controls' }, mode)),
      card('Warning color', 'Seconds before the end of an item.', warning),
      card('Show the next item', '', showNext),
      heading('Service order'), el('div', { className: 'card column' }, order), last);

    function apply(data) { timer = data; received = performance.now(); update(); tick(); }
    function update() {
      const key = JSON.stringify([timer?.revision, timer?.index, state.services, timer?.canUndo]);
      if (!timer || key === drawn) return;
      drawn = key;
      const chosen = picker.value || timer.id;
      picker.replaceChildren(...state.services.map(service => new Option(service.name, service.id)));
      if (state.services.some(service => service.id === chosen)) picker.value = chosen;
      const loaded = !!timer.items;
      const held = !!timer.hold;
      const locked = held || readOnly;
      load.disabled = locked || !state.services.length;
      controls.hidden = !loaded;
      plan.textContent = loaded ? timer.name : 'No service loaded';
      title.textContent = !loaded ? (state.services.length ? 'Load a service to begin' : 'Add a service first')
        : timer.items[timer.index]?.title ?? (timer.items[0].pre ? 'Pre-service starts in' : 'Service starts in');
      cueText.textContent = timer.cue?.text || '';
      if (!loaded) return;
      const { items, index, times } = timer;
      play.textContent = timer.deadline == null ? 'Start' : 'Pause';
      hold.textContent = held ? 'Release hold' : 'Emergency hold';
      back.disabled = locked || index <= 0;
      next.disabled = locked || index === items.length - 1;
      reset.disabled = locked || index < 0;
      play.disabled = locked;
      for (const control of [minus, plus, duration, setDuration]) control.disabled = locked || timer.timingMode === 'schedule';
      for (const control of [hold, cue, send, clear, warning, showNext]) control.disabled = readOnly;
      undo.disabled = !timer.canUndo || readOnly;
      mode.disabled = locked;
      const when = item => new Date(item.startsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      mode.replaceChildren(new Option('Full item length', 'full'),
        ...(timer.canSchedule ? times.flatMap(item => [new Option('End items on time · ' + when(item), 'end|' + item.id), new Option('Follow the clock · ' + when(item), 'follow|' + item.id)]) : []));
      mode.value = timer.schedule ? 'follow|' + timer.schedule : timer.timingMode === 'schedule' ? 'end|' + timer.planTimeId : 'full';
      if (document.activeElement !== warning) warning.value = timer.warning;
      showNext.checked = timer.showNext;
      order.replaceChildren(...items.map((item, at) => {
        const row = button('', () => command('jump', { index: at }));
        const start = timer.starts ? new Date(timer.starts[at]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' · ' : '';
        row.append(el('span', { textContent: start + (item.pre ? 'Pre-service · ' : '') + item.title }), el('span', { textContent: item.seconds ? clock(item.seconds * 1000) : 'Untimed' }));
        if (at === index) row.setAttribute('aria-current', 'true');
        row.disabled = locked;
        return row;
      }));
      last.textContent = timer.lastAction ? `Last change: ${timer.lastAction.actor.username}, ${new Date(timer.lastAction.at).toLocaleTimeString()}` : '';
    }
    function tick() {
      if (!timer) return;
      const passed = performance.now() - received;
      const running = timer.deadline != null;
      const ms = running ? timer.deadline - timer.now - passed : timer.remaining;
      time.textContent = timer.items ? clock(ms) : '--:--';
      now.dataset.tone = !timer.items ? 'normal' : timer.hold || ms < 0 ? 'danger' : ms <= timer.warning * 1000 ? 'warning' : 'normal';
      phase.textContent = !timer.items ? '' : timer.hold ? 'Emergency hold · stand by' : [running ? '' : 'Paused', ms < 0 ? 'Overtime' : ''].filter(Boolean).join(' · ');
      if (timer.variance) {
        const drift = running ? 0 : passed;
        const off = timer.variance.varianceMs + drift;
        variance.textContent = `${clock(Math.abs(off))} ${off > 0 ? 'behind' : 'ahead'} · finishes about ${new Date(timer.variance.predictedFinishAt + drift).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      } else variance.textContent = 'How the time for each item is worked out.';
    }
    async function refresh() {
      if (busy) return;
      const before = timer?.revision;
      const data = await api('timer');
      if (!busy && timer?.revision === before) apply(data);
    }
    return { node: view('Timer', '', card('Service', '', picker, load), now, controls), update, tick, refresh, every: 750 };
  }

  // --- Services ---
  function servicesPage() {
    const saved = el('div');
    const upcoming = el('div');
    const edit = service => ask({ title: service ? 'Edit service' : 'Add a service', confirm: 'Save', fields: [
      field('Name', { name: 'name', value: service?.name || '', placeholder: 'Sunday 9am' }),
      field('Planning Center plan ID', { name: 'serviceId', value: service?.serviceId || '', required: true, inputMode: 'numeric' })],
      submit: values => api(service ? 'services/' + encodeURIComponent(service.id) : 'services', values, { method: service ? 'PUT' : 'POST' }) }).then(refreshState);
    async function browse() {
      upcoming.replaceChildren(card('Loading upcoming plans…', ''));
      const found = await plans().catch(error => { upcoming.replaceChildren(); throw error; });
      const boxes = found.map(plan => el('input', { type: 'checkbox', value: plan.id, disabled: !!plan.existing, ariaLabel: plan.group }));
      const add = button('Add selected', async () => {
        const planIds = boxes.filter(box => box.checked).map(box => box.value);
        if (!planIds.length) throw new Error('Choose at least one plan.');
        const result = await api('pco/import', { planIds });
        notify(result.created.length === 1 ? '1 service added.' : `${result.created.length} services added.`);
        upcoming.replaceChildren();
        await refreshState();
      }, 'accent');
      upcoming.replaceChildren(...(found.length ? [...found.map((plan, at) => card([plan.group, plan.title].filter(Boolean).join(' · '),
        plan.when + (plan.existing ? ' · already added' : ''), boxes[at])), el('div', { className: 'transport' }, add)] : [card('No upcoming plans', 'Planning Center has no plans ahead.')]));
    }
    function update() {
      saved.replaceChildren(...(state.services.length ? state.services.map(service => card(service.name, 'Plan ' + service.serviceId + (service.id === state.activeServiceId ? ' · loaded' : ''),
        button('Edit', () => edit(service)),
        button('Remove', async () => {
          if (await ask({ title: 'Remove this service?', text: service.name + ' stays in Planning Center.', confirm: 'Remove',
            submit: () => api('services/' + encodeURIComponent(service.id), undefined, { method: 'DELETE' }) })) await refreshState();
        }))) : [card('No services yet', 'Add one from Planning Center below.')]));
    }
    return { node: view('Services', '', heading('Saved'), saved, heading('Add'),
      card('From Planning Center', 'Upcoming plans from every service type.', button('Browse plans', browse, 'accent')), upcoming,
      card('By plan ID', 'For a plan that is not listed.', button('Add…', () => edit())),
      card('Clear the screens', 'Unloads the current service.', button('Clear', async () => { await api('deselect', {}); await refreshState(); }))), update };
  }

  // --- Planning Center ---
  function planningCenterPage() {
    const body = el('div');
    let drawn;
    function update() {
      const { connected, organization, legacyKey } = state.pco;
      const key = [connected, organization, legacyKey, state.local].join();
      if (key === drawn) return;
      drawn = key;
      if (connected) {
        return body.replaceChildren(card(organization || 'Planning Center', 'Connected. The kiosk renews this sign-in by itself.', button('Disconnect', async () => {
          if (await ask({ title: 'Disconnect Planning Center?', text: 'Saved services stay, but no new plans load until someone signs in again.', confirm: 'Disconnect',
            submit: () => api('pco/oauth/disconnect', {}) })) await refreshState();
        })));
      }
      const wait = el('p', { className: 'note' });
      const start = button('Sign in with Planning Center', async () => {
        try {
          if (await signIn({ onWaiting: () => { wait.textContent = 'Finish signing in with your browser. This page continues by itself.'; } })) notify('Planning Center connected.');
        } finally { wait.textContent = ''; await refreshState(); }
      }, 'accent');
      body.replaceChildren(
        ...(legacyKey ? [card('Using an older API key', 'Sign in once to replace it. The key is then removed.')] : []),
        ...(state.local ? [card('On this computer', 'Opens Planning Center in your browser.', start), wait] : []),
        card('On your phone', 'Open Service Timer, scan the code on the kiosk screen and sign in there.', button('Show code on screens', showCode)),
        ...(state.local ? [] : [card('On the kiosk computer', 'Open Settings on the kiosk itself. Planning Center can only return to the device that starts the sign-in, so it cannot be started from this browser.')]));
    }
    return { node: view('Planning Center', 'Sign in with your own account. The kiosk never sees your password.', body), update, leave: cancelSignIn };
  }
  async function showCode() { await api('pairing/showqr', {}); notify('The code is on the kiosk screens for one minute.'); }

  // --- Phones and displays ---
  function displaysPage() {
    const list = el('div');
    const code = el('div');
    let expire;
    async function refresh() {
      const { displays } = await api('displays');
      list.replaceChildren(...(displays.length ? displays.map(display => card(display.name, display.connected ? 'Online' : 'Offline', button('Remove', async () => {
        if (await ask({ title: 'Remove this display?', text: display.name + ' stops showing the timer.', confirm: 'Remove', submit: () => api('displays/revoke', { id: display.id }) })) await refresh();
      }))) : [card('No extra displays', 'Apple TV and Android TV can also show this kiosk\'s timer.')]));
    }
    const add = async () => {
      let enrolled;
      const values = await ask({ title: 'Add a TV display', confirm: 'Create code', fields: [field('Name', { name: 'name', maxLength: 80, placeholder: 'Main auditorium' })],
        submit: async form => { enrolled = await api('displays/enroll', form); } });
      if (!values) return;
      clearTimeout(expire);
      code.replaceChildren(el('div', { className: 'card column' }, el('p', { className: 'note', textContent: 'On the TV open Settings, choose Connect external kiosk and enter:' }),
        el('pre', { textContent: `Address      ${location.protocol === 'https:' ? location.origin : enrolled.address || 'Connect this computer to the network'}\nFingerprint  ${enrolled.fingerprint}\nSetup code   ${enrolled.code}` })));
      expire = setTimeout(() => code.replaceChildren(card('Setup code expired', 'Create a new one to continue.')), enrolled.ttl);
    };
    return { node: view('Phones and displays', '', card('Pair a phone', 'Shows a code to scan in the Service Timer app.', button('Show code on screens', showCode, 'accent')),
      heading('TV displays'), list, card('Add a TV display', 'For a TV that should follow this kiosk.', button('Add…', add)), code), refresh, every: 5000 };
  }

  // --- Accounts ---
  const roles = { admin: 'Administrator', operator: 'Operator', viewer: 'Viewer' };
  function accountsPage() {
    const list = el('div');
    async function refresh() {
      const { accounts } = await api('operators');
      list.replaceChildren(...accounts.map(item => card(item.username, (roles[item.role] || item.role) + (item.primary ? ' · primary' : ''),
        ...(item.primary ? [button('Change password', password)] : [
          button('Edit', () => save(item)),
          button('Remove', async () => {
            if (await ask({ title: 'Remove this account?', text: item.username + ' is signed out everywhere.', confirm: 'Remove', submit: () => api('operators/remove', { username: item.username }) })) await refresh();
          })]))));
    }
    const newPassword = (title, props = {}) => field(title, { name: 'password', type: 'password', minLength: 8, autocomplete: 'new-password', ...props });
    const save = async item => {
      const role = field('Role', { name: 'role' }, 'select');
      role.lastElementChild.append(...Object.entries(roles).map(([value, name]) => new Option(name, value)));
      role.lastElementChild.value = item?.role || 'operator';
      const done = await ask({ title: item ? 'Edit ' + item.username : 'Add an account', confirm: 'Save', fields: [
        ...(item ? [] : [field('Username', { name: 'username', maxLength: 80, required: true, autocomplete: 'off' })]), role,
        newPassword(item ? 'New password (leave empty to keep)' : 'Password', { required: !item })],
        submit: ({ password: secret, ...values }) => api('operators', { username: item?.username, ...values, ...(secret && { password: secret }) }) });
      if (done) await refresh();
    };
    const password = async () => {
      if (await ask({ title: 'Change password', confirm: 'Change', fields: [
        field('Current password', { name: 'currentPassword', type: 'password', required: true, autocomplete: 'current-password' }), newPassword('New password', { name: 'newPassword', required: true })],
        submit: values => api('panel/password', values, { method: 'PUT' }) })) notify('Password changed. Other devices must sign in again.');
    };
    return { node: view('Accounts', 'Administrators change settings, operators run the timer, and viewers only watch.', list, card('Add an account', '', button('Add…', () => save()))), refresh, every: 15000 };
  }

  // --- This device ---
  function devicePage() {
    const save = changes => api('settings', changes, { method: 'PUT' }).then(() => { notify('Saved.'); return refreshState(); });
    const content = [];
    let refresh;
    const updates = [];
    if (state.tv.available || state.platform.os === 'linux') {
      const power = el('div', { className: 'note', textContent: 'Checking…' });
      refresh = async () => {
        const tv = await api('tv/status', undefined, { timeout: 20000 });
        power.textContent = !tv.available ? 'No TV that supports HDMI-CEC was found.' : tv.power === 'on' ? 'On' : tv.power === 'standby' ? 'Standby' : 'Unknown';
      };
      const auto = toggle('Turn the TV on before services', checked => save({ tvAutoOn: checked }));
      const lead = el('input', { type: 'number', min: 0, max: 600, ariaLabel: 'Minutes before', style: 'width:90px', onchange: () => attempt(() => save({ tvLeadMinutes: lead.valueAsNumber })) });
      updates.push(() => { auto.checked = state.tv.autoOn; if (document.activeElement !== lead) lead.value = state.tv.leadMinutes; });
      content.push(heading('TV'),
        el('div', { className: 'card' }, el('div', { className: 'label' }, 'TV power', power), el('div', { className: 'controls' },
          button('Turn on', async () => { await api('tv/on', {}); await refresh(); }), button('Turn off', async () => { await api('tv/off', {}); await refresh(); }))),
        card('Turn on before services', 'Uses the service and rehearsal times in Planning Center.', auto),
        card('Minutes before', '', lead));
    }
    if (state.wifi.supported) {
      const networks = el('div');
      const scan = async () => {
        networks.replaceChildren(card('Looking for networks…', ''));
        const { networks: found } = await api('wifi/networks', undefined, { timeout: 40000 }).catch(error => { networks.replaceChildren(); throw error; });
        const names = new Map();
        for (const item of found.sort((a, b) => (b.signal || 0) - (a.signal || 0))) if (item.ssid && !names.has(item.ssid)) names.set(item.ssid, item);
        networks.replaceChildren(...[...names.values()].map(item => card(item.ssid, item.inUse ? 'Connected' : item.security && item.security !== '--' ? 'Secured' : 'Open',
          button('Connect', async () => {
            if (await ask({ title: 'Connect to ' + item.ssid, confirm: 'Connect', fields: [field('Password', { name: 'password', type: 'password', autocomplete: 'off' })],
              submit: values => api('wifi/connect', { ssid: item.ssid, ...values }, { timeout: 60000 }) })) notify('Connected to ' + item.ssid + '.');
          }))));
      };
      content.push(heading('Wi-Fi'), card('Wireless networks', 'The password goes straight to the operating system.', button('Find networks', scan)), networks);
    }
    if (state.platform.os === 'linux') {
      const often = el('select', { ariaLabel: 'Restart schedule' });
      often.append(...[['', 'Never'], ['*', 'Every day'], ['1-5', 'Weekdays'], ...['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'].map((day, at) => [String(at), day])].map(([value, name]) => new Option(name, value)));
      const at = el('input', { type: 'time', ariaLabel: 'Restart time' });
      const schedule = () => attempt(() => {
        const [hour, minute] = (at.value || '04:00').split(':').map(Number);
        return save({ rebootCron: often.value ? `${minute} ${hour} * * ${often.value}` : null });
      });
      often.onchange = schedule;
      at.onchange = schedule;
      updates.push(() => {
        if ([often, at].includes(document.activeElement)) return;
        const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(state.reboot.cron || '');
        for (const option of often.querySelectorAll('[data-custom]')) option.remove();
        if (state.reboot.cron && !match) { const custom = new Option('Custom: ' + state.reboot.cron, 'custom'); custom.dataset.custom = '1'; custom.disabled = true; often.append(custom); }
        often.value = match ? match[3] : state.reboot.cron ? 'custom' : '';
        at.value = match ? match[2].padStart(2, '0') + ':' + match[1].padStart(2, '0') : '04:00';
        at.disabled = !match;
      });
      content.push(heading('Power'), card('Restart this computer', 'A regular restart keeps an unattended kiosk fresh.', often, at));
    }
    if (!content.length) content.push(card('Nothing to set here', 'TV power, Wi-Fi and restarts are handled by ' + (state.platform.os === 'darwin' ? 'macOS.' : 'Windows.')));
    return { node: view('This device', '', ...content), update: () => updates.forEach(item => item()), refresh, every: 30000 };
  }

  // --- Updates ---
  function updatesPage() {
    const result = el('div');
    const early = toggle('Include beta versions', checked => api('settings', { updatePrereleases: checked }, { method: 'PUT' }).then(refreshState));
    async function check() {
      result.replaceChildren(card('Checking…', ''));
      const info = await api('update/status', undefined, { timeout: 30000 }).catch(error => { result.replaceChildren(); throw error; });
      result.replaceChildren(info.updateAvailable
        ? card('Version ' + info.latestVersion + ' is available', info.note || '', info.canApplyUpdate && button('Install', install, 'accent'))
        : card('You are up to date', ''));
    }
    async function install() {
      const started = await api('update', {}, { timeout: 60000 });
      if (!started.ok) return result.replaceChildren(card('Download the update', started.hint, button('Open download page', () => { window.open(started.releaseUrl, '_blank', 'noopener'); }, 'accent')));
      updating = true;
      const bar = el('progress', { max: 100, value: 0 });
      const text = el('p', { className: 'note', textContent: 'Starting…' });
      result.replaceChildren(el('div', { className: 'card column' }, text, bar));
      // The server restarts while updating, so failed polls are expected.
      while (updating) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        const progress = await api('update/progress').catch(() => null);
        if (!progress) continue;
        bar.value = progress.progress || 0;
        text.textContent = progress.message || '';
        if (progress.state === 'done') { updating = false; notify('Update installed.'); return start(); }
        if (progress.state === 'error') { updating = false; throw new Error('Update failed: ' + (progress.message || 'unknown error')); }
      }
    }
    return { node: view('Updates', '', card('Service Timer ' + (state.version || ''), 'Installed version', button('Check for updates', check, 'accent')), result,
      card('Beta versions', 'Get new features earlier. They may be less reliable.', early)), update: () => { early.checked = state.updatePrereleases; } };
  }

  // --- Navigation ---
  const pages = {
    timer: ['Timer', timerPage, 'M9 5v4l2.5 2M9 2a7 7 0 1 0 0 14A7 7 0 0 0 9 2'],
    services: ['Services', servicesPage, 'M3 4h12v11H3zM3 7h12M6 2.5V5M12 2.5V5'],
    'planning-center': ['Planning Center', planningCenterPage, 'M7 11l4-4M8 5l1-1a3.5 3.5 0 0 1 5 5l-1 1M10 13l-1 1a3.5 3.5 0 0 1-5-5l1-1'],
    displays: ['Phones and displays', displaysPage, 'M2 3.5h14v9H2zM6 15.5h6'],
    accounts: ['Accounts', accountsPage, 'M9 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M3 15.5c0-3 2.7-4.5 6-4.5s6 1.5 6 4.5'],
    device: ['This device', devicePage, 'M3 3.5h12v8H3zM1.5 14.5h15'],
    updates: ['Updates', updatesPage, 'M9 2.5v8M5.5 7.5 9 11l3.5-3.5M3 14.5h12'],
  };
  const icon = path => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  };
  const allowed = () => !account || account.role === 'admin' ? Object.keys(pages) : ['timer'];

  let refreshTimer;
  function show() {
    if (!state) return;
    const key = allowed().includes(location.hash.slice(1)) ? location.hash.slice(1) : 'timer';
    page?.leave?.();
    clearTimeout(refreshTimer);
    page = pages[key][1]();
    $('nav').replaceChildren(...allowed().map(name => {
      const link = el('a', { href: '#' + name }, icon(pages[name][2]), pages[name][0]);
      if (name === key) link.setAttribute('aria-current', 'page');
      return link;
    }), ...(state.local && !root.classList.contains('shell') ? [el('a', { href: '/kiosk', className: 'end' }, icon('M2 3.5h14v9H2zM6 15.5h6'), 'Back to the kiosk screen')] : []),
    ...(account ? [el('a', { href: '#', className: state.local ? '' : 'end', onclick: event => { event.preventDefault(); attempt(async () => { await api('auth/logout', {}); await start(); }); } }, icon('M7 3H3.5v12H7M11 5.5 14.5 9 11 12.5M14 9H7'), 'Sign out ' + account.username)] : []));
    $('nav').hidden = false;
    document.body.classList.remove('signed-out');
    $('content').replaceChildren(page.node);
    $('content').scrollTop = 0;
    page.update?.();
    const current = page;
    (async function loop() {
      if (page !== current || !current.refresh) return;
      try { await current.refresh(); }
      catch (error) { if (error.status === 401) return start(); if (current.every > 2000) notify(error.message, true); }
      if (page === current) refreshTimer = setTimeout(loop, current.every);
    })();
  }
  addEventListener('hashchange', show);
  setInterval(() => page?.tick?.(), 100);

  // Requests that fail while the computer sleeps are retried on the next turn.
  async function refreshState() { state = await api('state'); page?.update?.(); }
  setInterval(() => { if (state && !updating) refreshState().catch(error => { if (error.status === 401) start(); }); }, 5000);

  // --- Signing in to the kiosk ---
  function signedOut(status) {
    state = null;
    page = null;
    $('nav').hidden = true;
    document.body.classList.add('signed-out');
    if (status.setupTokenRequired) {
      return $('content').replaceChildren(el('div', { className: 'sign-in' }, el('h1', { textContent: 'Set up this kiosk' }),
        el('p', { textContent: 'Scan the code on the kiosk screen with the Service Timer app, or choose Sign in on this computer on the kiosk itself. Then come back here.' })));
    }
    const setup = status.setupRequired;
    const error = el('p', { role: 'alert', style: 'color:var(--danger);min-height:20px;margin:8px 0' });
    const form = el('form', { className: 'sign-in' }, el('h1', { textContent: setup ? 'Create the administrator' : 'Sign in' }),
      field('Username', { name: 'username', required: true, autocomplete: 'username', autofocus: true }),
      field('Password', { name: 'password', type: 'password', required: true, minLength: setup ? 8 : 0, autocomplete: setup ? 'new-password' : 'current-password' }),
      setup && field('Confirm password', { name: 'confirm', type: 'password', required: true, autocomplete: 'new-password' }),
      el('button', { className: 'accent', textContent: setup ? 'Continue' : 'Sign in' }), error);
    form.onsubmit = async event => {
      event.preventDefault();
      const { confirm, ...values } = Object.fromEntries(new FormData(form));
      try {
        if (setup && confirm !== values.password) throw new Error('The passwords do not match.');
        await api(setup ? 'auth/setup' : 'auth/login', values);
        if (setup) location.hash = 'planning-center';
        await start();
      } catch (reason) { error.textContent = reason.message; }
    };
    $('content').replaceChildren(form);
    form.querySelector('input').focus();
  }

  async function start() {
    let status;
    try { status = await api('auth/status'); }
    catch { $('content').replaceChildren(view('Connecting…', 'Waiting for the kiosk to answer.')); return setTimeout(start, 2000); }
    account = status.account || null;
    if (status.setupRequired) return signedOut(status);
    try { state = await api('state'); } catch { return signedOut(status); }
    show();
  }
  start();
})();
