// Only the PWA-enabled footer loads this script. An earlier prompt must
// never replace a later offer or reopen a completed installation.
(function () {
  if (!('serviceWorker' in navigator)) return;
  const row = document.getElementById('pwa-install');
  function register() {
    navigator.serviceWorker.register('/sw.js').catch(() => console.warn('Offline worker unavailable'));
  }
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register);
  if (!row) return;
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return;
  const button = row.querySelector('button');
  const hint = row.querySelector('span');
  if (!button || !hint) return;
  const ios = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let active = false, installed = false, offer, latest;
  function show() {
    if (!active || installed || !(ios || offer)) return;
    hint.hidden = !ios;
    button.hidden = ios;
    row.hidden = false;
  }
  navigator.serviceWorker.ready.then(() => { active = true; show(); });
  window.addEventListener('appinstalled', () => {
    installed = true;
    row.hidden = true;
    offer = null;
  });
  if (ios) return;
  window.addEventListener('beforeinstallprompt', event => {
    if (installed) return;
    event.preventDefault();
    latest = offer = event;
    show();
  });
  button.onclick = async () => {
    if (!offer) return;
    const once = offer;
    offer = null;
    row.hidden = true;
    try { await once.prompt(); }
    catch {
      if (installed || latest !== once) return;
      button.hidden = true;
      hint.setAttribute('role', 'status');
      hint.textContent = 'Install unavailable. Try the browser menu.';
      hint.hidden = false;
    row.hidden = false;
    }
  };
})();
