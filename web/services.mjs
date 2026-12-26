import { formatDuration, timerView } from './timer.mjs';

// The kiosk checks both the timer revision and the plan hash when loading.
// Keep them from the same review, even while other remotes are active.
export function createServices({ dialog, request, command, expire }) {
  dialog.setAttribute('aria-labelledby', 'services-title');
  dialog.innerHTML = `
    <h2 id="services-title" tabindex="-1" autofocus>Choose service</h2>
    <div id="choices" hidden>
      <label for="service-id">Saved service</label>
      <select id="service-id"></select>
    </div>
    <p class="muted" role="status"></p>
    <p class="error" role="alert" tabindex="-1"></p>
    <div id="review" hidden>
      <h3 tabindex="-1"></h3>
      <p id="comparison"></p>
      <ol></ol>
      <p id="replacement"></p>
    </div>
    <div class="actions">
      <button id="close-services">Close</button>
      <button id="browse-plans">Browse Planning Center</button>
      <button id="refresh-services">Refresh list</button>
      <button id="import-plan" class="primary">Import plan</button>
      <button id="preview-service" class="primary">Preview plan</button>
      <button id="load-service" class="primary" aria-describedby="replacement">Load service</button>
    </div>`;
  const find = selector => dialog.querySelector(selector);
  const choices = find('#choices'), select = find('select'), review = find('#review');
  const browse = find('#browse-plans'), save = find('#import-plan');
  const refresh = find('#refresh-services'), preview = find('#preview-service'), load = find('#load-service');
  const status = find('[role=status]'), error = find('[role=alert]');
  const element = (tag, text) => {
    const node = dialog.ownerDocument.createElement(tag);
    node.textContent = text;
    return node;
  };
  let state, pending, plan, upcoming = false, failure = '';

  function clearReview() {
    pending?.abort();
    pending = plan = null;
    failure = status.textContent = '';
    review.hidden = true;
    find('ol').replaceChildren();
    find('h3').textContent = find('#replacement').textContent = '';
  }

  function update(next) {
    state = next;
    if (!dialog.open) return;
    const { timer, phase, busy } = state;
    if (phase === 'expired' || timer?.account?.role === 'viewer' ||
        (timer?.control?.enabled && !timer.control.mine)) return close();
    const blocked = phase === 'offline' ? state.message || 'Close this dialog to reconnect to the kiosk.'
      : phase !== 'online' ? 'Waiting for the kiosk to reconnect.'
      : timer?.hold ? 'Release the emergency hold before loading a service.' : '';
    if (plan && !pending && timer?.revision !== plan.revision) {
      clearReview();
      failure = 'The timer changed. Preview the plan again before replacing it.';
    }
    if (error.textContent !== (blocked || failure)) error.textContent = blocked || failure;
    for (const button of [refresh, browse, save, preview, load]) button.disabled = !!(blocked || busy || pending);
    select.disabled = !!(blocked || busy || ((plan || upcoming) && pending));
    const destination = upcoming ? 'Saved services' : 'Browse Planning Center';
    if (browse.textContent !== destination) browse.textContent = destination;
    save.hidden = choices.hidden || !upcoming;
    preview.hidden = choices.hidden || upcoming || !!plan;
    load.hidden = !plan;
  }

  // Each request owns its result only while the same dialog and selection
  // are open. A late response must never reveal the previous plan.
  async function run(message, task) {
    if (!dialog.open || pending || state.busy || state.phase !== 'online' || state.timer.hold) return;
    const controller = pending = new AbortController();
    failure = '';
    status.textContent = message;
    update(state);
    let focus;
    try {
      focus = await task(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.status === 401 && err.code !== 'unauthorized') return expire();
      failure = err.code === 'unauthorized' ? 'Ask an administrator to reconnect Planning Center on the kiosk.'
        : err.message || 'Could not read the service. Try again.';
    } finally {
      if (controller === pending) {
        pending = null;
        if (status.textContent === message) status.textContent = '';
        update(state);
        if (failure) error.focus();
        else focus?.focus();
      }
    }
  }

  function clearList() {
    clearReview();
    choices.hidden = true;
    select.replaceChildren();
  }

  async function readSaved(signal, planId) {
    const { services } = await request('/api/state', undefined, { signal }) || {};
    if (signal.aborted) return;
    if (!Array.isArray(services) || !services.every(service => service?.id && service.name)) {
      throw new Error('Could not read saved services. Refresh the list.');
    }
    if (planId && !services.some(service => service.serviceId === planId)) {
      throw new Error('Could not find that service. Refresh the list.');
    }
    if (!services.length) {
      status.textContent = 'No saved services yet. Browse Planning Center to import an upcoming plan.';
      return browse;
    }
    for (const service of services) {
      const option = element('option', service.name);
      option.value = service.id;
      option.selected = planId ? service.serviceId === planId : service.id === state.timer.id;
      select.append(option);
    }
    if (planId) status.textContent = 'Service saved. Preview the plan before loading.';
    find('label').textContent = 'Saved service';
    choices.hidden = false;
    return select;
  }

  async function readUpcoming(signal) {
    const { groups } = await request('/api/pco/plans', undefined, { signal }) || {};
    if (signal.aborted) return;
    if (!Array.isArray(groups) || !groups.every(group => Array.isArray(group?.serviceTypes) &&
        group.serviceTypes.every(type => Array.isArray(type?.plans) && type.plans.every(entry => entry?.id)))) {
      throw new Error('Could not read upcoming plans. Refresh the list.');
    }
    for (const group of groups) {
      const folder = element('optgroup', '');
      folder.label = group.name;
      for (const type of group.serviceTypes) {
        for (const entry of type.plans) {
          if (entry.existing) continue;
          const date = entry.shortDates || entry.dates || entry.sortDate || entry.id;
          const option = element('option', [type.name, date, entry.title].filter(Boolean).join(' · '));
          option.value = entry.id;
          folder.append(option);
        }
      }
      if (folder.children.length) select.append(folder);
    }
    if (!select.children.length) {
      status.textContent = 'No new upcoming plans. Check your saved services or refresh the list.';
      return browse;
    }
    status.textContent = 'Import saves a service to the kiosk without changing the timer.';
    find('label').textContent = 'Upcoming plan';
    choices.hidden = false;
    return select;
  }

  function readList() {
    clearList();
    const message = upcoming ? 'Getting plans from Planning Center…' : 'Getting saved services…';
    return run(message, upcoming ? readUpcoming : readSaved);
  }

  save.onclick = () => run('Saving service…', async signal => {
    const id = select.value;
    const { created, skipped } = await request('/api/pco/import', { planIds: [id] }, { signal }) || {};
    if (signal.aborted) return;
    if (!Array.isArray(created) || !Array.isArray(skipped)) {
      throw new Error('Import unconfirmed. Check saved services before trying again.');
    }
    // Another remote can import this plan between browsing and saving.
    if (!created.some(item => item?.serviceId === id) &&
        !skipped.some(item => item?.id === id && item.reason === 'already exists')) {
      throw new Error('That plan is no longer available. Refresh the list.');
    }
    upcoming = false;
    choices.hidden = true;
    select.replaceChildren();
    return readSaved(signal, id);
  });

  preview.onclick = () => run('Getting the latest plan from Planning Center…', async signal => {
    const { revision, name, items } = state.timer;
    const id = select.value;
    const data = await request('/api/timer/plan', { id }, { signal });
    if (signal.aborted) return;
    if (state.timer?.revision !== revision) throw new Error('The timer changed. Preview the plan again.');
    if (data?.id !== id || !data.name || !data.planHash || !Array.isArray(data.items) ||
        !data.items.length || !data.items.every(item => item?.title && Number.isFinite(item.seconds))) {
      throw new Error('Could not read this plan. Refresh the list and try again.');
    }
    find('h3').textContent = data.name;
    find('#comparison').textContent = !data.loaded ? '' : data.changed
      ? 'Planning Center has changes since this plan was loaded.' : 'Matches the loaded plan.';
    const order = find('ol');
    for (const item of data.items) {
      const duration = item.seconds ? formatDuration(item.seconds) : 'Untimed';
      order.append(element('li', `${item.title} · ${duration}`));
    }
    find('#replacement').textContent = items
      ? `This will end “${name}” and start the new timer paused.`
      : 'The timer will start paused.';
    load.textContent = items ? 'Replace timer' : 'Load service';
    plan = { id, planHash: data.planHash, revision };
    review.hidden = false;
    return find('h3');
  });

  load.onclick = () => plan && run('Loading service…', async signal => {
    const { id, planHash, revision } = plan;
    const loaded = await command({ action: 'load', id, planHash }, revision);
    if (signal.aborted) return;
    if (loaded) return close();
    clearReview();
    failure = state.phase === 'online' && state.message || 'Check the timer and preview this plan again.';
    update(state);
    error.focus();
  });

  function reset() {
    clearList();
    upcoming = false;
    error.textContent = '';
  }
  function close() {
    reset();
    dialog.close();
  }
  dialog.onclose = () => { if (!dialog.open) reset(); };
  find('#close-services').onclick = close;
  select.onchange = () => {
    if (upcoming) failure = '';
    else clearReview();
    update(state);
  };
  refresh.onclick = readList;
  browse.onclick = () => { upcoming = !upcoming; return readList(); };

  function open() {
    if (dialog.open || state?.phase !== 'online' || state.busy || !timerView(state.timer).can.load) return;
    dialog.showModal();
    return readList();
  }
  return { open, close, update };
}
