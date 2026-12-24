'use strict';

(() => {
  const messages = {
    connected: ['Planning Center connected', 'You can close this page and return to Service Timer.'],
    cancelled: ['Sign-in cancelled', 'Return to Service Timer to try again.'],
    error: ['Sign-in did not finish', 'Return to Service Timer and start again.'],
  };
  const [title, text] = messages[location.hash.slice(1)] || messages.error;
  document.querySelector('h1').textContent = title;
  document.querySelector('p').textContent = text;
  // Set only when the kiosk's own browser started this. A desktop app opens the
  // person's usual browser instead, which must stay on this message.
  if (sessionStorage.getItem('kiosk-sign-in')) {
    window.close();
    setTimeout(() => location.replace('/kiosk'), 1500);
  }
})();
