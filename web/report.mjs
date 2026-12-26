import { formatDuration } from './timer.mjs';

// History is a snapshot. Only refresh on request, keeping the selected run
// even if another service has since taken its place.
export function createReport({ dialog, request, expire }) {
  dialog.setAttribute('aria-labelledby', 'report-title');
  dialog.innerHTML = `
    <h2 id="report-title" tabindex="-1" autofocus>Service report</h2>
    <p class="muted" role="status"></p>
    <p class="error" role="alert"></p>
    <div id="report-data" hidden>
      <label for="report-run">Service</label>
      <select id="report-run"></select>
      <table role="table">
        <caption></caption>
        <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Item</th><th scope="col" role="columnheader">Planned</th><th scope="col" role="columnheader">Actual</th></tr></thead>
        <tbody role="rowgroup"></tbody>
        <tfoot role="rowgroup"></tfoot>
      </table>
    </div>
    <div class="actions">
      <button id="close-report">Close</button>
      <button id="refresh-report" class="primary">Refresh report</button>
    </div>`;
  const find = selector => dialog.querySelector(selector);
  const data = find('#report-data'), select = find('select'), refresh = find('#refresh-report');
  const status = find('[role=status]'), error = find('[role=alert]');
  let state, pending, runs = [], failure = '';

  function element(tag, text) {
    const node = dialog.ownerDocument.createElement(tag);
    node.textContent = text;
    return node;
  }

  function hasTimes(entry) {
    return Number.isFinite(entry?.plannedSeconds) && Number.isFinite(entry.actualMs);
  }

  function row(title, { plannedSeconds, actualMs }) {
    const tr = dialog.ownerDocument.createElement('tr');
    tr.role = 'row';
    const heading = element('th', title);
    heading.role = 'rowheader';
    heading.scope = 'row';
    function time(label, seconds) {
      const cell = element('td', formatDuration(seconds));
      cell.role = 'cell';
      cell.setAttribute('data-label', label);
      return cell;
    }
    tr.append(heading, time('Planned', plannedSeconds), time('Actual', Math.round(actualMs / 1000)));
    return tr;
  }

  function showRun() {
    const run = runs.find(run => run.id === select.value);
    const label = run.endedAt == null ? 'Time recorded through ' : 'Ended ';
    find('caption').textContent = run.name + ' · ' + label + new Date(run.updatedAt).toLocaleString() +
      (run.partial ? ' · Partial record' : '');
    find('tbody').replaceChildren(...run.items.map(item => row(item.title, item)));
    find('tfoot').replaceChildren(row('Total', run));
  }

  function update(next) {
    state = next;
    if (!dialog.open) return;
    if (state.phase === 'expired') return close();
    const online = state.phase === 'online';
    const message = online ? failure : state.message || 'Waiting for the kiosk to reconnect.';
    if (error.textContent !== message) error.textContent = message;
    refresh.disabled = !!pending || !online;
  }

  async function read() {
    if (!dialog.open || pending || state.phase !== 'online') return;
    const controller = pending = new AbortController();
    failure = '';
    status.textContent = 'Getting service history…';
    update(state);
    try {
      const history = await request('/api/timer/history', undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(history?.runs)) throw new Error();
      const list = history.active ? [history.active, ...history.runs] : history.runs;
      if (!list.every(run => typeof run?.id === 'string' && hasTimes(run) &&
          Array.isArray(run.items) && run.items.every(hasTimes))) throw new Error();
      const selected = select.value;
      runs = list;
      select.replaceChildren(...runs.map(run => {
        const date = new Date(run.openedAt).toLocaleString();
        const option = element('option', (run.endedAt == null ? 'Current · ' : '') + run.name + ' · ' + date);
        option.value = run.id;
        return option;
      }));
      data.hidden = !runs.length;
      if (runs.length) {
        select.value = runs.some(run => run.id === selected) ? selected : runs[0].id;
        showRun();
      }
      status.textContent = runs.length ? 'Service history updated.' : 'No services recorded yet.';
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.status === 401) return expire();
      status.textContent = '';
      failure = err.message || 'Could not read service history. Refresh to try again.';
    } finally {
      if (pending === controller) {
        pending = null;
        update(state);
      }
    }
  }

  function reset() {
    pending?.abort();
    pending = null;
    runs = [];
    failure = status.textContent = error.textContent = find('caption').textContent = '';
    data.hidden = true;
    for (const node of [select, find('tbody'), find('tfoot')]) node.replaceChildren();
  }
  function close() {
    reset();
    dialog.close();
  }
  dialog.onclose = () => { if (!dialog.open) reset(); };
  find('#close-report').onclick = close;
  select.onchange = showRun;
  refresh.onclick = read;

  function open() {
    if (dialog.open || state?.phase !== 'online') return;
    dialog.showModal();
    return read();
  }
  return { open, close, update };
}
