'use strict';

(() => {
  if (location.pathname !== '/nowplaying' && !new URLSearchParams(location.search).has('tv')) return;
  const panel = document.createElement('div');
  panel.hidden = true;
  panel.style.cssText = [
    'position:fixed','right:2vw','bottom:3vh','z-index:1000','pointer-events:none',
    'padding:1.4vmin 2vmin','background:#101b27','border:1px solid #48736d',
    'border-radius:1.6vmin','box-shadow:0 6px 24px #0008','text-align:left',
    'color:#f3f7ff','font:600 1.8vmin system-ui','white-space:nowrap'
  ].join(';');
  panel.textContent = 'Match on your phone';
  const icons = document.createElement('div');
  icons.style.cssText = 'font:4.5vmin/1.4 "Noto Color Emoji", "Segoe UI Emoji", sans-serif;margin-top:.4vmin';
  const bar = document.createElement('div');
  bar.style.cssText = 'height:.3vmin;background:#65dfc4;margin-top:1vmin;transform-origin:left';
  panel.append(icons, bar);
  document.body.append(panel);
  const qrPanel = document.createElement('div');
  qrPanel.hidden = true;
  qrPanel.style.cssText = 'position:fixed;left:2vw;bottom:3vh;padding:1.2vmin;background:#101b27;border:1px solid #48736d;border-radius:1.2vmin;color:white;text-align:center;font:600 1.6vmin system-ui;z-index:900';
  const qrLabel = document.createElement('p');
  qrLabel.textContent = 'Scan in Service Timer';
  const qrImage = document.createElement('img');
  qrImage.alt = 'Service Timer pairing QR code';
  qrImage.style.cssText = 'width:18vmin;height:18vmin;display:block;margin:auto;image-rendering:pixelated';
  qrPanel.append(qrLabel, qrImage);
  document.body.append(qrPanel);
  let locator = null, qrHide;
  async function refreshQr() {
    try {
      const response = await fetch('/api/pairing/qr', { cache:'no-store', signal:AbortSignal.timeout(3000) });
      if (!response.ok) throw Error('QR unavailable');
      const data = await response.json();
      const idle = location.pathname === '/nowplaying';
      if (data.locator && (idle || data.visible) && typeof qrcode === 'function') {
        qrLabel.textContent = data.setupRequired ? 'Open Service Timer on your phone and scan to set up' : 'Scan in Service Timer';
        qrImage.style.width = qrImage.style.height = data.setupRequired ? '34vmin' : '18vmin';
        if (locator !== data.locator) {
          const code = qrcode(0, 'M');
          code.addData(data.locator); code.make();
          qrImage.src = code.createDataURL(5, 20);
          locator = data.locator;
        }
        qrPanel.hidden = false;
        clearTimeout(qrHide);
        if (!idle) qrHide = setTimeout(() => { qrPanel.hidden = true; }, data.ttl);
      } else { qrPanel.hidden = true; }
    } catch { qrPanel.hidden = true; }
    setTimeout(refreshQr, 2500);
  }
  refreshQr();
  let hide;
  async function poll() {
    try {
      const response = await fetch('/api/pairing/display', { cache:'no-store', signal:AbortSignal.timeout(3000) });
      if (!response.ok) return;
      const { emojis, ttl } = await response.json();
      if (!emojis) panel.hidden = true;
      else {
        if (panel.hidden || icons.textContent !== emojis) {
          icons.textContent = emojis;
          panel.hidden = false;
          bar.animate([{transform:'scaleX(' + ttl / 30000 + ')'}, {transform:'scaleX(0)'}],
            { duration:ttl, fill:'forwards' });
          clearTimeout(hide);
          hide = setTimeout(() => { panel.hidden = true; }, ttl);
        }
      }
    } catch { /* A network interruption must never freeze the prompt on screen. */ }
    setTimeout(poll, panel.hidden ? 900 : 450);
  }
  poll();
})();
