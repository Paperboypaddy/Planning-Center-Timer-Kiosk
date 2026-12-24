'use strict';

(() => {
  const { api, clock, el, signIn, cancelSignIn, plans, loadPlan } = window.ServiceTimer;
  const $ = id => document.getElementById(id);
  const screen = $('screen');
  const sheet = $('sheet');
  const desktop = navigator.userAgent.includes('Electron');
  let data = null;
  let received = 0;

  // --- What the kiosk shows. The server decides the words and the screen. ---
  function draw(img, text) {
    if (img.dataset.text === text) return;
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    img.src = code.createDataURL(8, 32);
    img.dataset.text = text;
  }
  function setText(id, value) {
    const node = $(id);
    if (node.textContent !== value) node.textContent = value;
  }

  function render() {
    const { view, locator, wifi } = data;
    const age = performance.now() - received;
    screen.dataset.screen = view.screen;
    const timing = view.screen === 'timer';
    const remaining = !timing ? 0 : data.deadline == null ? data.remaining : data.deadline - data.now - age;
    const over = timing && remaining < 0;
    screen.dataset.tone = data.hold || over ? 'danger' : timing && remaining <= data.warning * 1000 ? 'warning' : 'normal';
    const value = timing ? clock(remaining) : '--:--';
    setText('clock', value);
    $('clock').classList.toggle('long', value.length > 6);
    setText('eyebrow', view.eyebrow);
    setText('title', view.title);
    setText('message', over && view.overtime || view.message);
    setText('cue', view.cue);
    $('cue').hidden = !view.cue;
    setText('next', view.next);

    const large = view.qr === 'large' && !!locator;
    const small = view.qr === 'small' && !!locator;
    $('codes').hidden = !large && !wifi?.qr;
    $('clock').hidden = !timing && view.screen !== 'ready';
    $('large-code').hidden = !large;
    $('small-code').hidden = !small;
    if (large) draw($('large-code').firstElementChild, locator);
    if (small) draw($('small-code'), locator);
    $('wifi-code').hidden = !wifi?.qr;
    $('large-code').lastElementChild.hidden = !wifi?.qr;
    if (wifi?.qr) draw($('wifi-code').firstElementChild, wifi.qr);
    $('symbols').hidden = !data.symbols || data.symbolsTtl <= age;
    $('symbols').querySelector('b').textContent = data.symbols || '';
    setText('detail', age > 2500 ? `Reconnecting · ${Math.floor(age / 1000)}s ago` : view.detail);

    // The one step a TV cannot offer: finish setup on this computer.
    const offer = data.local && !wifi && (view.screen === 'setup' || view.screen === 'signin');
    $('local').hidden = !offer;
    if (offer) setText('local', 'Sign in on this computer');
  }

  async function poll() {
    try {
      const sent = performance.now();
      const next = await api('display', undefined, { timeout: 4000 });
      received = (sent + performance.now()) / 2;
      data = next;
    } catch (error) {
      // Opened from another device without an account.
      if (error.status === 401) return location.replace('/');
    }
    setTimeout(poll, 750);
  }
  setInterval(() => { if (data) render(); }, 100);
  poll();

  // --- Settings stay hidden until someone uses the mouse or keyboard. ---
  let hide;
  function hideSettings() {
    $('settings').hidden = true;
    document.body.classList.add('idle');
  }
  function reveal() {
    document.body.classList.remove('idle');
    if (data?.local && !sheet.open) $('settings').hidden = false;
    clearTimeout(hide);
    hide = setTimeout(hideSettings, 6000);
  }
  hideSettings();
  for (const event of ['pointermove', 'pointerdown', 'keydown']) addEventListener(event, reveal);
  $('settings').onclick = () => menu();
  $('local').onclick = () => run(continueSetup);

  // --- Local steps, in the same order as the phone app. ---
  let error;
  function open(title, text, ...content) {
    error = el('p', { className: 'error', role: 'alert' });
    sheet.replaceChildren(el('h2', { textContent: title }), text ? el('p', { textContent: text }) : '', ...content);
    const actions = sheet.querySelector('.actions');
    if (actions) actions.before(error); else sheet.append(error);
    $('settings').hidden = true;
    if (!sheet.open) sheet.showModal();
    (sheet.querySelector('[autofocus]') || sheet.querySelector('button'))?.focus();
  }
  const close = () => sheet.close();
  sheet.addEventListener('close', cancelSignIn);
  const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className });
  const actions = (...buttons) => el('div', { className: 'actions' }, ...buttons);

  async function run(step) {
    const buttons = [...sheet.querySelectorAll('button')];
    for (const item of buttons) item.disabled = true;
    if (error) error.textContent = '';
    try { await step(); }
    catch (reason) {
      if (!sheet.open) open('Something went wrong', '', actions(button('Close', close)));
      error.textContent = reason.message;
    } finally { for (const item of buttons) item.disabled = false; }
  }

  async function continueSetup() {
    const { setupRequired, authenticated } = await api('auth/status');
    if (setupRequired) return createAdministrator();
    if (!(await api('pco/status')).connected) return planningCenter(authenticated);
    return choosePlan();
  }

  function createAdministrator() {
    const field = (label, props) => el('label', {}, label, el('input', { required: true, ...props }));
    const form = el('form', {},
      field('Username', { name: 'username', autocomplete: 'username', maxLength: 80, autofocus: true }),
      field('Password', { name: 'password', type: 'password', autocomplete: 'new-password', minLength: 8 }),
      field('Confirm password', { name: 'confirm', type: 'password', autocomplete: 'new-password', minLength: 8 }),
      actions(el('button', { className: 'primary', textContent: 'Continue' }), button('Cancel', close)));
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        const values = Object.fromEntries(new FormData(form));
        if (values.password !== values.confirm) throw new Error('The passwords do not match.');
        await api('auth/setup', { username: values.username, password: values.password });
        planningCenter();
      });
    };
    open('Create the kiosk administrator', 'Phones use this account to control the timer. It is separate from Planning Center.', form);
  }

  function planningCenter() {
    const start = button('Sign in with Planning Center', () => run(async () => {
      const connected = await signIn({ onWaiting: () => {
        open('Finish in your browser', 'Sign in to Planning Center and allow access. This screen continues by itself.',
          actions(button('Cancel', () => { cancelSignIn(); planningCenter(); })));
      } }).catch(reason => { planningCenter(); throw reason; });
      if (connected) await choosePlan();
    }), 'primary');
    open('Connect Planning Center', 'Service Timer reads your upcoming plans. Your Planning Center password is never shared with the kiosk.',
      actions(start, button('Not now', close)));
  }

  async function choosePlan() {
    open('Choose a service', 'Loading upcoming plans…', actions(button('Close', close)));
    const upcoming = await plans().catch(reason => { throw reason; });
    if (!sheet.open) return;
    const list = el('div', { className: 'list' }, upcoming.map(plan =>
      el('button', { type: 'button', onclick: () => run(async () => { await loadPlan(plan); close(); }) },
        el('span', { textContent: [plan.group, plan.title].filter(Boolean).join(' · ') }), el('small', { textContent: plan.when }))));
    open('Choose a service', upcoming.length ? '' : 'There are no upcoming plans in Planning Center.', list, actions(button('Close', close)));
  }

  async function menu() {
    const [timer, pco] = await Promise.all([api('timer').catch(() => null), api('pco/status').catch(() => null)]);
    const command = (action, extra = {}) => () => run(async () => {
      const current = await api('timer');
      const index = action === 'jump' ? { index: current.index + 1 } : {};
      await api('timer', { action, revision: current.revision, indexAtClick: current.index, ...index, ...extra });
      close();
    });
    const settings = () => {
      if (desktop) window.open('/'); else location.assign('/#from-kiosk');
      close();
    };
    const controls = !timer?.items ? [] : timer.hold ? [button('Release hold', command('releaseHold'))] : [
      button(timer.deadline == null ? 'Start' : 'Pause', command(timer.deadline == null ? 'start' : 'pause')),
      ...(timer.items[timer.index + 1] ? [button('Next item', command('jump'))] : []),
      button('Emergency hold', command('hold'))];
    open('Kiosk settings', 'This computer hosts Service Timer on your local network.', actions(
      ...controls,
      ...(data.setupRequired || !pco?.connected ? [button('Sign in on this computer', () => run(continueSetup), 'primary')]
        : timer?.hold ? [] : [button('Choose service', () => run(choosePlan), 'primary')]),
      ...(!data.setupRequired ? [button('Show phone QR', () => run(async () => { await api('pairing/showqr', {}); close(); }))] : []),
      button('All settings', settings), button('Return', close)));
  }
})();
