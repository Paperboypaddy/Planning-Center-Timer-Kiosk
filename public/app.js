'use strict';

(function () {
  const grid = document.getElementById('service-grid');
  const badge = document.getElementById('status-badge');
  const dialog = document.getElementById('service-dialog');
  const form = document.getElementById('service-form');
  const fName = document.getElementById('f-name');
  const fServiceId = document.getElementById('f-serviceid');
  const fDisplayType = document.getElementById('f-displaytype');
  const fCountdownMode = document.getElementById('f-countdownmode');
  const templateInput = document.getElementById('url-template');
  const saveTemplateBtn = document.getElementById('save-template');
  const saveTemplateMsg = document.getElementById('save-template-msg');

  let state = null;
  let editingId = null;
  let authState = null;
  let updating = false;

  const authView = document.getElementById('auth-view');
  const panelView = document.getElementById('panel-view');
  const authTitle = document.getElementById('auth-title');
  const authHint = document.getElementById('auth-hint');
  const authUsername = document.getElementById('auth-username');
  const authPassword = document.getElementById('auth-password');
  const authConfirmWrap = document.getElementById('auth-confirm-wrap');
  const authConfirm = document.getElementById('auth-confirm');
  const authSubmit = document.getElementById('auth-submit');
  const authMsg = document.getElementById('auth-msg');
  const logoutBtn = document.getElementById('logout');

  async function api(path, opts) {
    const res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts));
    if (res.status === 401 && !updating && !path.startsWith('/api/auth/')) checkAuth();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || ('HTTP ' + res.status)), { status: res.status, detail: data.detail });
    return data;
  }

  function setAuthMsg(text, cls) {
    authMsg.textContent = text;
    authMsg.className = 'msg' + (cls ? ' ' + cls : '');
  }

  function showAuth(mode) {
    authView.classList.remove('hidden');
    panelView.classList.add('hidden');
    logoutBtn.classList.add('hidden');
    authTitle.textContent = mode === 'setup' ? 'Create admin account' : 'Sign in';
    authHint.textContent = mode === 'setup'
      ? 'This is the first time the kiosk is being set up. Choose the admin username and password (8+ characters) for the control panel.'
      : 'Enter your admin login to use the control panel.';
    authConfirmWrap.classList.toggle('hidden', mode !== 'setup');
    authPassword.setAttribute('autocomplete', mode === 'setup' ? 'new-password' : 'current-password');
    setAuthMsg('', '');
  }

  function showPanel() {
    authView.classList.add('hidden');
    panelView.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
    refresh();
  }

  async function checkAuth() {
    try {
      authState = await api('/api/auth/status');
    } catch (err) {
      authState = { authenticated: false, setupRequired: false };
    }
    if (authState.authenticated) showPanel();
    else if (authState.setupRequired) showAuth('setup');
    else showAuth('login');
  }

  authSubmit.addEventListener('click', async () => {
    const username = authUsername.value.trim();
    const password = authPassword.value;
    if (!username) { setAuthMsg('Username is required.', 'err'); return; }
    if (authState && authState.setupRequired) {
      if (password.length < 8) { setAuthMsg('Password must be at least 8 characters.', 'err'); return; }
      if (password !== authConfirm.value) { setAuthMsg('Passwords do not match.', 'err'); return; }
      try {
        await api('/api/auth/setup', { method: 'POST', body: JSON.stringify({ username, password }) });
        authState = { authenticated: true, setupRequired: false };
        showPanel();
      } catch (err) { setAuthMsg(err.message, 'err'); }
    } else {
      try {
        await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
        authPassword.value = '';
        authState = { authenticated: true, setupRequired: false };
        showPanel();
      } catch (err) { setAuthMsg(err.message, 'err'); }
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (err) { /* ignore */ }
    authUsername.value = '';
    authPassword.value = '';
    authState = { authenticated: false, setupRequired: false };
    showAuth('login');
  });

  function updateStatus() {
    const connected = !!(state && state.kiosk && state.kiosk.connected);
    badge.textContent = connected ? 'kiosk connected' : 'kiosk offline';
    badge.classList.toggle('badge-off', !connected);
  }

  function mkCard(s) {
    const active = s.id === state.activeServiceId;

    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'service' + (active ? ' active' : '');
    el.dataset.id = s.id;

    if (active) {
      const live = document.createElement('span');
      live.className = 'live';
      live.textContent = 'LIVE';
      el.appendChild(live);
    }

    const name = document.createElement('span');
    name.className = 'service-name';
    name.textContent = s.name;

    const sub = document.createElement('span');
    sub.className = 'service-sub';
    sub.textContent = s.serviceId + (s.displayType ? ' \u00b7 ' + s.displayType : '');

    const actions = document.createElement('span');
    actions.className = 'actions';

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.addEventListener('click', (ev) => { ev.stopPropagation(); openDialog(s); });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = 'Delete';
    del.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!confirm('Remove \u201c' + s.name + '\u201d?')) return;
      try {
        await api('/api/services/' + encodeURIComponent(s.id), { method: 'DELETE' });
      } catch (err) {
        alert('Could not delete: ' + err.message);
      }
      refresh();
    });

    actions.appendChild(edit);
    actions.appendChild(del);
    el.appendChild(name);
    el.appendChild(sub);
    el.appendChild(actions);

    el.addEventListener('click', () => selectService(s));
    return el;
  }

  function render() {
    updateStatus();
    templateInput.value = state.urlTemplate;
    renderPco();
    syncRemoteState();
    populateDisplayTypes();
    syncTvSettings();
    syncReboot();
    syncWifi();
    syncUpdateToggle();
    document.getElementById('update-version').textContent = (state && state.version) || '\u2014';
    grid.innerHTML = '';

    if (!state.services.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No services yet. Tap \u201c+ Add service\u201d to create one.';
      grid.appendChild(empty);
      return;
    }

    for (const s of state.services) grid.appendChild(mkCard(s));
  }

  async function refresh() {
    if (updating) return;
    if (!authState || !authState.authenticated) return;
    try {
      state = await api('/api/state');
    } catch (err) {
      badge.textContent = 'offline';
      badge.classList.add('badge-off');
      return;
    }
    render();
  }

  async function selectService(s) {
    try {
      const r = await api('/api/select', { method: 'POST', body: JSON.stringify({ id: s.id }) });
      if (r.skipped) { /* already showing it */ }
    } catch (err) {
      alert(err.status === 502
        ? 'Selection saved, but the kiosk browser is not reachable yet. It will switch over when it reconnects.'
        : 'Could not select: ' + err.message);
    }
    refresh();
  }

  function openDialog(s) {
    editingId = s ? s.id : null;
    document.getElementById('dialog-title').textContent = s ? 'Edit service' : 'Add service';
    fName.value = s ? s.name : '';
    fServiceId.value = s ? s.serviceId : '';
    fDisplayType.value = s && s.displayType ? s.displayType : '';
    fCountdownMode.value = s && s.countdownMode ? s.countdownMode : '';
    dialog.showModal();
    fName.focus();
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const payload = {
      name: fName.value.trim(),
      serviceId: fServiceId.value.trim(),
      displayType: fDisplayType.value.trim(),
      countdownMode: fCountdownMode.value.trim(),
    };
    if (!payload.serviceId) { alert('PCO service/plan ID is required.'); return; }
    try {
      if (editingId) {
        await api('/api/services/' + encodeURIComponent(editingId), { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await api('/api/services', { method: 'POST', body: JSON.stringify(payload) });
      }
      dialog.close();
      refresh();
    } catch (err) {
      alert('Could not save: ' + err.message);
    }
  });

  document.getElementById('dialog-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (ev) => {
    if (ev.target === dialog) dialog.close();
  });

  saveTemplateBtn.addEventListener('click', async () => {
    const urlTemplate = templateInput.value.trim();
    if (!urlTemplate) { saveTemplateMsg.textContent = 'Template cannot be empty.'; saveTemplateMsg.className = 'msg err'; return; }
    const defaultDisplayType = document.getElementById('default-display-type').value || null;
    const defaultTheme = document.getElementById('default-theme').value || null;
    const defaultCountdownMode = document.getElementById('default-countdown-mode').value || null;
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ urlTemplate, defaultDisplayType, defaultTheme, defaultCountdownMode }),
      });
      saveTemplateMsg.textContent = 'Settings saved.';
      saveTemplateMsg.className = 'msg ok';
    } catch (err) {
      saveTemplateMsg.textContent = 'Save failed: ' + err.message;
      saveTemplateMsg.className = 'msg err';
    }
  });

  document.getElementById('add-service').addEventListener('click', () => openDialog(null));

  document.getElementById('idle-button').addEventListener('click', async () => {
    try {
      await api('/api/deselect', { method: 'POST' });
    } catch (err) {
      alert('Could not switch to idle page: ' + err.message);
    }
    refresh();
  });

  // --- TV (CEC) + reboot ---

  const tvStatusEl = document.getElementById('tv-status');
  const tvAutoOnEl = document.getElementById('tv-auto-on');
  const tvLeadEl = document.getElementById('tv-lead');
  const tvMsgEl = document.getElementById('tv-msg');

  function setTvMsg(text, cls) {
    tvMsgEl.textContent = text;
    tvMsgEl.className = 'msg' + (cls ? ' ' + cls : '');
  }

  async function refreshTvStatus() {
    if (!authState || !authState.authenticated) return;
    try {
      const r = await api('/api/tv/status');
      if (!r.available) {
        tvStatusEl.textContent = 'CEC unavailable (cec-utils not installed or no HDMI-CEC device)';
        tvStatusEl.className = 'tv-status tv-off';
      } else {
        const power = r.power === 'on' ? 'ON' : r.power === 'standby' ? 'STAND BY' : 'unknown';
        tvStatusEl.textContent = 'TV power: ' + power;
        tvStatusEl.className = 'tv-status ' + (r.power === 'on' ? 'tv-on' : 'tv-off');
      }
    } catch (err) {
      tvStatusEl.textContent = 'CEC status unavailable';
      tvStatusEl.className = 'tv-status tv-off';
    }
  }

  document.getElementById('tv-on').addEventListener('click', async () => {
    try { await api('/api/tv/on', { method: 'POST' }); setTvMsg('TV on command sent.', 'ok'); } catch (e) { setTvMsg('Failed: ' + e.message, 'err'); }
    refreshTvStatus();
  });
  document.getElementById('tv-off').addEventListener('click', async () => {
    try { await api('/api/tv/off', { method: 'POST' }); setTvMsg('TV off command sent.', 'ok'); } catch (e) { setTvMsg('Failed: ' + e.message, 'err'); }
    refreshTvStatus();
  });
  document.getElementById('tv-refresh').addEventListener('click', refreshTvStatus);

  document.getElementById('save-tv').addEventListener('click', async () => {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          tvAutoOn: tvAutoOnEl.checked,
          tvLeadMinutes: Number(tvLeadEl.value) || 0,
        }),
      });
      setTvMsg('TV settings saved.', 'ok');
    } catch (err) {
      setTvMsg('Save failed: ' + err.message, 'err');
    }
    refresh();
  });

  function syncTvSettings() {
    if (!state) return;
    // On platforms without CEC (Windows/macOS), hide the whole TV section.
    const unsupported = state.platform && state.platform.os !== 'linux' && !(state.tv && state.tv.available);
    document.getElementById('tv-controls').classList.toggle('hidden', unsupported);
    document.getElementById('tv-unsupported').classList.toggle('hidden', !unsupported);
    tvAutoOnEl.checked = !!(state.tv && state.tv.autoOn);
    tvLeadEl.value = (state.tv && state.tv.leadMinutes) || 0;
  }

  // --- Reboot schedule (easy selector writes the cron) ---

  const rebootFreq = document.getElementById('reboot-freq');
  const rebootDay = document.getElementById('reboot-day');
  const rebootTime = document.getElementById('reboot-time');
  const rebootCron = document.getElementById('reboot-cron');
  const rebootMsg = document.getElementById('reboot-msg');

  function setRebootMsg(text, cls) {
    rebootMsg.textContent = text;
    rebootMsg.className = 'msg' + (cls ? ' ' + cls : '');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function simpleToCron() {
    const freq = rebootFreq.value;
    if (freq === 'never' || freq === 'custom' || !rebootTime.value) return '';
    const [h, m] = rebootTime.value.split(':').map(Number);
    if (freq === 'daily') return m + ' ' + h + ' * * *';
    if (freq === 'weekdays') return m + ' ' + h + ' * * 1-5';
    return m + ' ' + h + ' * * ' + rebootDay.value; // weekly
  }

  // Parse a cron back into the easy selector (or mark it "Custom").
  function cronToSimple(cron) {
    const base = { day: '0', time: '04:00' };
    if (!cron) return Object.assign({ freq: 'never' }, base);
    const c = String(cron).trim();
    let r = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(c);
    if (r) return Object.assign({ freq: 'daily' }, base, { time: pad2(r[2]) + ':' + pad2(r[1]) });
    r = /^(\d{1,2}) (\d{1,2}) \* \* 1-5$/.exec(c);
    if (r) return Object.assign({ freq: 'weekdays' }, base, { time: pad2(r[2]) + ':' + pad2(r[1]) });
    r = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(c);
    if (r) return Object.assign({ freq: 'weekly', day: r[3] }, base, { time: pad2(r[2]) + ':' + pad2(r[1]) });
    return Object.assign({ freq: 'custom' }, base);
  }

  function syncReboot() {
    if (!state) return;
    const simple = cronToSimple(state.reboot && state.reboot.cron);
    rebootFreq.value = simple.freq;
    rebootDay.value = simple.day;
    rebootTime.value = simple.time;
    rebootCron.value = (state.reboot && state.reboot.cron) || '';
    rebootDay.disabled = simple.freq !== 'weekly';
  }

  function onRebootChanged() {
    const freq = rebootFreq.value;
    rebootDay.disabled = freq !== 'weekly';
    if (freq !== 'custom') rebootCron.value = simpleToCron();
  }

  rebootFreq.addEventListener('change', onRebootChanged);
  rebootDay.addEventListener('change', onRebootChanged);
  rebootTime.addEventListener('change', onRebootChanged);
  // If the operator edits the cron directly, re-sync the easy selector.
  rebootCron.addEventListener('change', () => {
    const simple = cronToSimple(rebootCron.value);
    rebootFreq.value = simple.freq;
    rebootDay.value = simple.day;
    rebootTime.value = simple.time;
    rebootDay.disabled = simple.freq !== 'weekly';
  });

  document.getElementById('save-reboot').addEventListener('click', async () => {
    const cron = rebootCron.value.trim() || null;
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ rebootCron: cron }) });
      setRebootMsg(cron ? 'Reboot schedule saved (' + cron + ').' : 'Reboot schedule cleared.', 'ok');
    } catch (err) {
      setRebootMsg('Save failed: ' + err.message, 'err');
    }
    refresh();
  });

  // --- Admin password ---

  document.getElementById('save-panel-password').addEventListener('click', async () => {
    const currentPassword = document.getElementById('panel-current').value;
    const newPassword = document.getElementById('panel-new').value;
    const msgEl = document.getElementById('panel-password-msg');
    if (newPassword.length < 8) {
      msgEl.textContent = 'New password must be at least 8 characters.';
      msgEl.className = 'msg err';
      return;
    }
    try {
      await api('/api/panel/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      msgEl.textContent = 'Panel password changed. You\u2019ll be asked to log in again with the new one.';
      msgEl.className = 'msg ok';
      document.getElementById('panel-current').value = '';
      document.getElementById('panel-new').value = '';
    } catch (err) {
      msgEl.textContent = 'Could not change: ' + err.message;
      msgEl.className = 'msg err';
    }
  });

  // --- Software update ---

  const updatePrereleasesEl = document.getElementById('update-prereleases');
  function syncUpdateToggle() {
    if (!state) return;
    updatePrereleasesEl.checked = !!state.updatePrereleases;
  }
  updatePrereleasesEl.addEventListener('change', async () => {
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ updatePrereleases: updatePrereleasesEl.checked }) });
    } catch (err) {
      alert('Could not save: ' + err.message);
    }
    refresh();
  });

  document.getElementById('check-update').addEventListener('click', async () => {
    const resultEl = document.getElementById('update-result');
    const applyWrap = document.getElementById('update-apply');
    const hintEl = document.getElementById('update-hint');
    resultEl.textContent = 'Checking\u2026';
    resultEl.className = 'msg';
    applyWrap.classList.add('hidden');
    hintEl.classList.add('hidden');
    try {
      const r = await api('/api/update/status');
      if (r.updateAvailable) {
        resultEl.textContent = 'Update available: version ' + r.latestVersion + ' (you have ' + r.version + ').';
        resultEl.className = 'msg ok';
        if (r.canApplyUpdate) {
          applyWrap.classList.remove('hidden');
          hintEl.classList.remove('hidden');
          hintEl.textContent = r.note || 'Apply it below, or download from the release page.';
        } else {
          hintEl.classList.remove('hidden');
          hintEl.textContent =
            r.note ||
            'In-app install is not available on this install \u2014 update via nixos-rebuild / your package manager.';
        }
      } else if (r.note) {
        resultEl.textContent = 'No release published yet \u2014 you\u2019re on the latest.';
        resultEl.className = 'msg';
      } else {
        resultEl.textContent = 'You\u2019re up to date (version ' + r.version + ').';
        resultEl.className = 'msg ok';
      }
    } catch (err) {
      resultEl.textContent = 'Could not check: ' + err.message;
      resultEl.className = 'msg err';
    }
  });

  document.getElementById('apply-update').addEventListener('click', async () => {
    const resultEl = document.getElementById('update-result');
    const applyWrap = document.getElementById('update-apply');
    resultEl.textContent = 'Applying\u2026';
    resultEl.className = 'msg';
    try {
      const r = await api('/api/update', { method: 'POST' });
      if (r.ok) {
        // The kiosk will reinstall and restart. Stream the progress bar from
        // the server's update-state file (which survives the server restart,
        // and whose endpoint is public precisely so we can keep polling).
        updating = true;
        applyWrap.classList.add('hidden');
        resultEl.textContent = '';
        showUpdateProgress({ progress: 0, message: 'Starting update\u2026' });
        pollUpdateProgress();
        updatePollTimer = setInterval(pollUpdateProgress, 1000);
      } else {
        resultEl.textContent = r.hint || 'Not automatic on this platform.';
        resultEl.className = 'msg';
        if (r.releaseUrl) {
          resultEl.textContent += ' Download: ' + r.releaseUrl;
        }
      }
    } catch (err) {
      resultEl.textContent = 'Update failed: ' + err.message;
      resultEl.className = 'msg err';
    }
  });

  const updateProgressWrap = document.getElementById('update-progress');
  const updateProgressBar = document.getElementById('update-progress-bar');
  const updateProgressLabel = document.getElementById('update-progress-label');
  let updatePollTimer = null;

  function stopUpdatePoll() {
    if (updatePollTimer) {
      clearInterval(updatePollTimer);
      updatePollTimer = null;
    }
    updating = false;
  }

  function showUpdateProgress(s) {
    updateProgressWrap.classList.remove('hidden');
    const pct = Math.max(0, Math.min(100, Math.round((s && s.progress) || 0)));
    updateProgressBar.style.width = pct + '%';
    updateProgressLabel.textContent = (s && s.message) || '';
    updateProgressBar.classList.toggle('bar-error', !!(s && s.state === 'error'));
  }

  async function pollUpdateProgress() {
    try {
      const r = await fetch('/api/update/progress');
      if (!r.ok) return;
      const s = await r.json();
      showUpdateProgress(s);
      if (s.state === 'done') {
        updateProgressBar.style.width = '100%';
        updateProgressLabel.textContent = 'Update complete. The panel restarted \u2014 sign in again to continue.';
        stopUpdatePoll();
        setTimeout(refresh, 1500);
      } else if (s.state === 'error') {
        updateProgressLabel.textContent = 'Update failed: ' + (s.message || 'unknown error');
        stopUpdatePoll();
        refresh();
      }
    } catch (err) {
      // The control server restarts mid-update, so a failed poll is expected
      // and we simply keep trying.
    }
  }

  // --- Wi-Fi (supported SBCs only, e.g. Raspberry Pi) ---

  const wifiSection = document.getElementById('wifi-section');
  const wifiStatusEl = document.getElementById('wifi-status');
  const wifiNetworkSel = document.getElementById('wifi-network');
  const wifiPassword = document.getElementById('wifi-password');
  const wifiTogglePass = document.getElementById('wifi-toggle-pass');

  function syncWifi() {
    if (!state || !state.wifi) return;
    // Only shown on supported hardware (Raspberry Pi + NetworkManager); on
    // Windows/macOS/unsupported boards the whole section stays hidden.
    wifiSection.classList.toggle('hidden', !state.wifi.supported);
  }

  function setWifiMsg(text, cls) {
    const el = document.getElementById('wifi-msg');
    el.textContent = text;
    el.className = 'msg' + (cls ? ' ' + cls : '');
  }

  // Show/Hide password toggle: usable only once something has been typed, and
  // it flips back to hidden if the field is cleared.
  function syncPassToggle() {
    const hasText = wifiPassword.value.length > 0;
    wifiTogglePass.disabled = !hasText;
    if (!hasText) {
      wifiPassword.type = 'password';
      wifiTogglePass.textContent = 'Show';
    }
  }
  wifiPassword.addEventListener('input', syncPassToggle);
  wifiTogglePass.addEventListener('click', () => {
    const showing = wifiPassword.type === 'text';
    wifiPassword.type = showing ? 'password' : 'text';
    wifiTogglePass.textContent = showing ? 'Show' : 'Hide';
  });

  document.getElementById('wifi-scan').addEventListener('click', async () => {
    wifiStatusEl.textContent = 'Scanning for networks\u2026 (a few seconds)';
    wifiStatusEl.className = 'msg';
    try {
      const r = await api('/api/wifi/networks');
      const nets = r.networks || [];
      wifiNetworkSel.innerHTML = '';
      const seen = {};
      const sorted = nets.slice().sort((a, b) => (b.signal || 0) - (a.signal || 0));
      for (const n of sorted) {
        if (!n.ssid || seen[n.ssid]) continue;
        seen[n.ssid] = true;
        const o = document.createElement('option');
        o.value = n.ssid;
        o.textContent = n.ssid
          + ((n.security && n.security !== '--') ? '  \u00b7  ' + n.security : '')
          + (n.inUse ? '  \u00b7  (connected)' : '');
        wifiNetworkSel.appendChild(o);
      }
      if (!sorted.length) {
        const o = document.createElement('option');
        o.value = '';
        o.textContent = 'No networks found';
        wifiNetworkSel.appendChild(o);
      }
      wifiStatusEl.textContent = sorted.length + ' network(s) found. Select one and enter its password.';
      wifiStatusEl.className = 'msg ok';
    } catch (err) {
      wifiStatusEl.textContent = 'Scan failed: ' + err.message;
      wifiStatusEl.className = 'msg err';
    }
  });

  document.getElementById('wifi-connect').addEventListener('click', async () => {
    const ssid = wifiNetworkSel.value;
    if (!ssid) {
      setWifiMsg('Select a network first.', 'err');
      return;
    }
    setWifiMsg('Connecting to \u201c' + ssid + '\u201d\u2026', '');
    try {
      await api('/api/wifi/connect', { method: 'POST', body: JSON.stringify({ ssid, password: wifiPassword.value }) });
      setWifiMsg('Connected to \u201c' + ssid + '\u201d. The kiosk may take a moment to get an IP address.', 'ok');
      wifiPassword.value = '';
      syncPassToggle();
    } catch (err) {
      setWifiMsg('Could not connect: ' + err.message, 'err');
    }
  });

  // --- Planning Center import section ---

  const pcoUnconfigured = document.getElementById('pco-unconfigured');
  const pcoImport = document.getElementById('pco-import');
  const pcoKeyInput = document.getElementById('pco-key');
  const pcoStatusLine = document.getElementById('pco-status-line');
  const pcoList = document.getElementById('pco-list');
  let pcoPlans = [];

  function renderPco() {
    const configured = !!(state && state.pco && state.pco.configured);
    pcoUnconfigured.classList.toggle('hidden', configured);
    pcoImport.classList.toggle('hidden', !configured);
    if (configured) {
      pcoStatusLine.textContent = state.pco.viaEnv
        ? 'Connected (key from KIOSK_PCO_API_KEY).'
        : 'Connected (key stored on this device).';
      pcoStatusLine.className = 'msg ok';
    }
  }

  document.getElementById('pco-save-key').addEventListener('click', async () => {
    const apiKey = pcoKeyInput.value.trim();
    const msgEl = document.getElementById('pco-key-msg');
    try {
      const r = await api('/api/pco/config', { method: 'PUT', body: JSON.stringify({ apiKey }) });
      msgEl.textContent = r.configured ? 'Key saved.' : 'Key cleared.';
      msgEl.className = 'msg ' + (r.configured ? 'ok' : 'err');
      pcoKeyInput.value = '';
      await refresh();
    } catch (err) {
      msgEl.textContent = 'Save failed: ' + err.message;
      msgEl.className = 'msg err';
    }
  });

  document.getElementById('pco-load').addEventListener('click', async () => {
    pcoStatusLine.textContent = 'Loading plans\u2026';
    pcoStatusLine.className = 'msg';
    try {
      const r = await api('/api/pco/plans');
      const groups = r.groups || [];
      pcoPlans = groups.flatMap((g) => g.serviceTypes.flatMap((st) => st.plans));
      pcoList.innerHTML = '';
      if (!pcoPlans.length) {
        pcoStatusLine.textContent = 'No upcoming plans found.';
        pcoStatusLine.className = 'msg';
        return;
      }
      for (const group of groups) pcoList.appendChild(pcoFolder(group));
      pcoStatusLine.textContent = pcoPlans.length + ' upcoming plan(s) across ' + groups.length + ' group(s). Select the ones to add.';
      pcoStatusLine.className = 'msg ok';
    } catch (err) {
      pcoStatusLine.textContent = 'Load failed: ' + err.message;
      pcoStatusLine.className = 'msg err';
    }
  });

  function pcoPlanRow(plan) {
    const label = document.createElement('label');
    label.className = 'pco-item' + (plan.existing ? ' existing' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'plan-cb';
    cb.value = plan.id;
    cb.disabled = !!plan.existing;

    const body = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'pco-name';
    name.textContent = plan.serviceTypeName + (plan.title ? ' \u2014 ' + plan.title : '');
    const meta = document.createElement('span');
    meta.className = 'pco-meta';
    meta.textContent = plan.shortDates || plan.sortDate || ('plan #' + plan.id);
    body.append(name);
    body.appendChild(document.createElement('br'));
    body.appendChild(meta);

    label.append(cb, body);
    if (plan.existing) {
      const tag = document.createElement('span');
      tag.className = 'pco-tag';
      tag.textContent = 'added';
      label.appendChild(tag);
    }
    return label;
  }

  // One folder: a collapsible <details> with a select-all per service type.
  function pcoFolder(group) {
    const details = document.createElement('details');
    details.className = 'pco-folder';
    details.open = true;

    const summary = document.createElement('summary');
    const total = group.serviceTypes.reduce((n, st) => n + st.plans.length, 0);
    summary.textContent = group.name + ' (' + total + ')';

    const typesBox = document.createElement('div');
    for (const st of group.serviceTypes) {
      const header = document.createElement('div');
      header.className = 'pco-type';
      const selAll = document.createElement('input');
      selAll.type = 'checkbox';
      selAll.className = 'select-all-cb';
      selAll.addEventListener('change', () => {
        const state = selAll.checked;
        header.parentElement
          .querySelectorAll('input.plan-cb[data-type="' + st.id + '"]')
          .forEach((cb) => { if (!cb.disabled) cb.checked = state; });
      });
      const label = document.createElement('span');
      label.textContent = st.name + ' (' + st.plans.length + ')';
      header.append(selAll, label);
      typesBox.appendChild(header);
      for (const plan of st.plans) {
        const row = pcoPlanRow(plan);
        row.querySelector('input.plan-cb').dataset.type = st.id;
        typesBox.appendChild(row);
      }
    }

    details.append(summary, typesBox);
    return details;
  }

  document.getElementById('pco-add-selected').addEventListener('click', async () => {
    const planIds = Array.from(pcoList.querySelectorAll('input[type="checkbox"]:checked')).map((c) => c.value);
    if (!planIds.length) { alert('Select at least one plan.'); return; }
    pcoStatusLine.textContent = 'Adding\u2026';
    pcoStatusLine.className = 'msg';
    try {
      const r = await api('/api/pco/import', { method: 'POST', body: JSON.stringify({ planIds }) });
      pcoStatusLine.textContent =
        (r.created ? r.created.length : 0) + ' added, ' + (r.skipped ? r.skipped.length : 0) + ' skipped.';
      pcoStatusLine.className = 'msg ok';
      await refresh();
    } catch (err) {
      pcoStatusLine.textContent = 'Import failed: ' + err.message;
      pcoStatusLine.className = 'msg err';
    }
  });

  // --- Kiosk remote control (stream + input forwarding) ---

  const remoteStart = document.getElementById('remote-start');
  const remoteStop = document.getElementById('remote-stop');
  const remoteStatus = document.getElementById('remote-status');
  const remoteView = document.getElementById('remote-view');
  const kioskView = document.getElementById('kiosk-view');
  const kioskType = document.getElementById('kiosk-type');
  let remoteEs = null;

  function setRemoteStatus(text, cls) {
    remoteStatus.textContent = text;
    remoteStatus.className = 'msg' + (cls ? ' ' + cls : '');
  }

  // Fill the display-type and countdown-mode dropdowns (service dialog +
  // settings defaults) from the server's known option lists.
  function populateDisplayTypes() {
    const types = (state && state.displayTypes) || [];
    for (const sel of [fDisplayType, document.getElementById('default-display-type')]) {
      const current = sel.value;
      sel.innerHTML = '';
      const blank = document.createElement('option');
      blank.value = '';
      blank.textContent = '(PCO default)';
      sel.appendChild(blank);
      for (const t of types) {
        const o = document.createElement('option');
        o.value = t;
        o.textContent = t;
        sel.appendChild(o);
      }
      if (types.includes(current)) sel.value = current;
    }
    const modes = (state && state.countdownModes) || [];
    for (const sel of [fCountdownMode, document.getElementById('default-countdown-mode')]) {
      const current = sel.value;
      sel.innerHTML = '';
      const blank = document.createElement('option');
      blank.value = '';
      blank.textContent = '(PCO default)';
      sel.appendChild(blank);
      for (const m of modes) {
        const o = document.createElement('option');
        o.value = m;
        o.textContent = m;
        sel.appendChild(o);
      }
      if (modes.includes(current)) sel.value = current;
    }
    document.getElementById('default-theme').value = (state && state.defaultTheme) || '';
    document.getElementById('default-countdown-mode').value = (state && state.defaultCountdownMode) || '';
  }

  document.getElementById('apply-kiosk-settings').addEventListener('click', async () => {
    saveTemplateMsg.textContent = 'Applying\u2026';
    saveTemplateMsg.className = 'msg';
    try {
      const r = await api('/api/kiosk/settings/apply', { method: 'POST' });
      const bits = [];
      if (r.applied.displayType) bits.push('display type: ' + r.applied.displayType);
      if (r.applied.theme) bits.push('theme: ' + r.applied.theme);
      if (r.applied.countdownMode) bits.push('countdown: ' + r.applied.countdownMode);
      saveTemplateMsg.textContent = bits.length ? 'Applied ' + bits.join(', ') + '.' : 'Nothing set to apply yet.';
      saveTemplateMsg.className = 'msg ok';
    } catch (err) {
      saveTemplateMsg.textContent = 'Apply failed: ' + err.message;
      saveTemplateMsg.className = 'msg err';
    }
  });

  function remoteInput(body) {
    api('/api/remote/input', { method: 'POST', body: JSON.stringify(body) }).catch(() => {});
  }

  function kioskPointerPos(e) {
    const rect = kioskView.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * kioskView.naturalWidth),
      y: Math.round(((e.clientY - rect.top) / rect.height) * kioskView.naturalHeight),
    };
  }

  function connectRemoteStream() {
    if (remoteEs) remoteEs.close();
    remoteEs = new EventSource('/api/remote/stream');
    remoteEs.onopen = () => setRemoteStatus('Streaming the kiosk. Tap the screen to click.', 'ok');
    remoteEs.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.active === false) { stopRemote(); return; }
      if (msg.data) kioskView.src = 'data:image/jpeg;base64,' + msg.data;
    };
    remoteEs.onerror = () => {
      if (remoteEs && remoteEs.readyState === EventSource.CLOSED) {
        remoteEs = null;
        setRemoteStatus('Stream ended.', 'err');
      }
    };
  }

  function stopRemote() {
    if (remoteEs) { remoteEs.close(); remoteEs = null; }
    remoteView.classList.add('hidden');
    remoteStart.disabled = false;
    setRemoteStatus('Remote control stopped.', 'ok');
  }

  remoteStart.addEventListener('click', async () => {
    try {
      await api('/api/remote/start', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://login.planningcenteronline.com/' }),
      });
      remoteView.classList.remove('hidden');
      remoteStart.disabled = true;
      connectRemoteStream();
    } catch (err) {
      setRemoteStatus('Could not start: ' + err.message, 'err');
    }
  });

  remoteStop.addEventListener('click', async () => {
    try { await api('/api/remote/stop', { method: 'POST' }); } catch (err) { /* ignore */ }
    stopRemote();
  });

  kioskView.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const p = kioskPointerPos(e);
    remoteInput({ type: 'mouse', event: 'move', x: p.x, y: p.y });
    remoteInput({ type: 'mouse', event: 'down', x: p.x, y: p.y });
  });
  kioskView.addEventListener('pointermove', (e) => {
    if (e.buttons > 0) {
      e.preventDefault();
      const p = kioskPointerPos(e);
      remoteInput({ type: 'mouse', event: 'move', x: p.x, y: p.y });
    }
  });
  kioskView.addEventListener('pointerup', (e) => {
    const p = kioskPointerPos(e);
    remoteInput({ type: 'mouse', event: 'up', x: p.x, y: p.y });
  });

  kioskType.addEventListener('input', () => {
    const text = kioskType.value;
    if (text) remoteInput({ type: 'text', text });
    kioskType.value = '';
  });
  kioskType.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Tab' || e.key === 'Escape') {
      e.preventDefault();
      remoteInput({ type: 'key', key: e.key });
    }
  });

  // Re-attach the stream if the page reloads while remote control is active.
  // render() keeps this in sync with the server's remote state.
  function syncRemoteState() {
    if (!state || !state.remote) return;
    if (state.remote.active && !remoteEs) {
      remoteView.classList.remove('hidden');
      remoteStart.disabled = true;
      connectRemoteStream();
    } else if (!state.remote.active && remoteEs) {
      stopRemote();
    }
  }

  checkAuth();
  setInterval(refresh, 5000);
  setInterval(refreshTvStatus, 30000); // CEC status is slower to query
})();
