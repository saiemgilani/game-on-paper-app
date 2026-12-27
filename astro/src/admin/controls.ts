import { api, writeResult } from './api';
import { control, element, esc } from './view';

export function wireControls() {
  // ---- preview mode toggle ----
  const pvBtn = control('preview-toggle', HTMLButtonElement);
  // the button stays disabled until the state it would toggle is known, and
  // during a toggle, so a quick click cannot race the initial GET
  function pvRender(enabled: boolean) {
    pvBtn.textContent = `Preview: ${enabled ? 'ON' : 'off'}`;
    pvBtn.classList.toggle('btn-warning', enabled);
    pvBtn.classList.toggle('btn-outline-warning', !enabled);
    pvBtn.dataset.on = enabled ? '1' : '';
    pvBtn.disabled = false;
  }
  api('preview').then((d) => pvRender(d.enabled)).catch(() => { pvBtn.textContent = 'Preview: ?'; });
  pvBtn.addEventListener('click', async () => {
    pvBtn.disabled = true;
    try {
      const on = !pvBtn.dataset.on;
      const d = await api('preview', '', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
      pvRender(d.enabled);
    } catch { pvBtn.disabled = false; }
  });

  // ---- shareable preview link ----
  const plBtn = control('preview-link', HTMLButtonElement);
  plBtn.addEventListener('click', async () => {
    const path = window.prompt('Path the link should open (the preview cookie it sets works site-wide):', '/');
    if (path === null) return;
    plBtn.disabled = true;
    try {
      const d = await api('preview-link', '', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
      await navigator.clipboard.writeText(d.url);
      plBtn.textContent = 'Copied!';
    } catch (e) {
      plBtn.textContent = 'Failed';
      console.error('preview-link', e);
    }
    setTimeout(() => { plBtn.textContent = 'Copy preview link'; plBtn.disabled = false; }, 1500);
  });

  // ---- ops: versions + purge (Overview tab) ----
  async function loadVersions() {
    try {
      const v = await api('version');
      const sha = (v.app_version ?? '').slice(0, 8);
      const py = v.python?.sportsdataverse ?? {};
      element('ops-version').innerHTML =
        `<div class="kv"><span>worker / api build</span><b class="mono">${sha ? `<a href="https://github.com/saiemgilani/game-on-paper-app/commit/${esc(v.app_version)}">${esc(sha)}</a>` : '?'}</b></div>` +
        `<div class="kv"><span>sportsdataverse-py</span><b class="mono">${esc(py.version ?? '?')} @ ${py.sha ? `<a href="https://github.com/sportsdataverse/sportsdataverse-py/commit/${esc(py.sha)}">${esc(py.sha.slice(0, 8))}</a>` : '?'}</b></div>` +
        `<div class="kv"><span>python api</span><b class="mono">${esc(v.python?.status ?? 'ok')}</b></div>`;
    } catch { element('ops-version').textContent = 'version lookup failed'; }
  }
  loadVersions();
  element('ops-purge').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tag = control('purge-tag', HTMLSelectElement).value;
    const ids = control('purge-ids', HTMLInputElement).value.replace(/\s/g, '');
    const out = element('purge-result');
    if (!tag && !ids) { out.textContent = 'pick a tag or give ids'; return; }
    // a tag is for this purge only: the next one starts on no tag, so ids typed later never purge a tag left showing
    control('purge-tag', HTMLSelectElement).value = '';
    out.textContent = 'purging…';
    try {
      const response = await fetch(`/admin/api/purge-game?tags=${encodeURIComponent(tag)}&ids=${encodeURIComponent(ids)}&queue=1`, { method: 'POST' });
      const d = writeResult.parse(await response.json());
      // 'queue-purges': what Cloudflare's purge limit refused is cleared from a queue in the next minutes
      const [waiting, done] = [true, false].map((q) => Object.entries(d.results ?? {}).filter(([, v]) => (v === 'queued') === q).map(([k]) => k).join(', '));
      out.textContent = d.ok && d.results ? [done && `purged: ${done}`, waiting && `queued: ${waiting}`].filter(Boolean).join('; ') : `failed: ${JSON.stringify(d.results ?? d.error).slice(0, 120)}`;
    } catch (err) { out.textContent = `error: ${err}`; }
  });
}
