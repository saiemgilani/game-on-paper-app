// Only the PWA-enabled footer loads this script. An earlier prompt must
// never replace a later offer or reopen a completed installation.
(function () {
  // Private and embedded contexts can expose the property but deny access.
  let ready;
  try { ready = navigator.serviceWorker?.ready; } catch { return; }
  if (!ready) return;
  const row = document.getElementById('pwa-install');
  let failed = false;
  async function register() {
    try { await navigator.serviceWorker.register('/sw.js'); }
    catch {
      failed = true;
      console.warn('Offline worker unavailable');
    }
  }
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register);
  if (!row) return;
  const display = matchMedia('(display-mode: standalone)');
  if (display.matches || navigator.standalone) return;
  const button = row.querySelector('button');
  const hint = row.querySelector('span');
  if (!button || !hint) return;
  const ios = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let active = false, installed = false, offer, latest;
  function show() {
    if (!active || installed || !(ios || offer)) return;
    const retry = document.activeElement === hint;
    hint.hidden = !ios;
    button.hidden = ios;
    row.hidden = false;
    if (retry && !ios) button.focus({ preventScroll: true });
  }
  ready.then(() => { active = true; show(); });
  function retire() {
    installed = true;
    row.hidden = true;
    offer = null;
  }
  window.addEventListener('appinstalled', retire);
  display.addEventListener?.('change', () => { if (display.matches) retire(); });
  window.addEventListener('pageshow', event => {
    if (!event.persisted || installed) return;
    if (display.matches || navigator.standalone) retire();
  });
  if (ios) return;
  window.addEventListener('beforeinstallprompt', event => {
    // Leave the browser's default install path alone without a usable offer.
    if (installed || (failed && !active) || typeof event.prompt !== 'function') return;
    event.preventDefault();
    latest = offer = event;
    show();
  });
  button.onclick = async () => {
    if (!offer) return;
    const restore = document.activeElement === button;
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
      // Keep the keyboard at the instructions unless the reader moved on.
      if (restore && (document.activeElement === document.body || document.activeElement === button)) {
        hint.tabIndex = -1;
        hint.focus({ preventScroll: true });
      }
    }
  };
})();
