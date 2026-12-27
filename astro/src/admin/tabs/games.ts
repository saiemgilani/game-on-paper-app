import { api, writeResult, type ResponseFor } from '../api';
import { STATUS, element, esc, fmt, hhmm, segbar, table } from '../view';

export async function refreshGames() {
  const [d, guards, pins] = await Promise.all([
    api('games'),
    api('guards').catch(() => ({ marks: [] })),
    api('source-override').catch((): ResponseFor<'source-override'> => ({ ok: false, error: 'request failed' })),
  ]);
  const markBy = Object.fromEntries((guards.marks ?? []).map((m) => [String(m.game_id), m]));
  table('t-watchlist', ['Game', 'Score', 'Status', 'Req 30m', 'Render', 'Cache intent', 'ESPN fetch', 'DQ lints', 'Guard'],
    (d.watchlist ?? []).map((w) => {
      const m = markBy[String(w.game_id)];
      return { cells: [
        `<a href="/game/${esc(w.game_id)}" target="_blank">${esc(w.matchup ?? w.game_id)}</a>`,
        `${fmt(w.away_score)}–${fmt(w.home_score)}`, esc(w.status ?? '—'),
        w.req_30m ?? 0, esc(w.render_outcome ?? 'ok'),
        esc((w.cache_status ?? '—').slice(0, 24)),
        w.espn_status == null ? '—' : `<span class="mono">${esc(w.espn_status)} · ${fmt(w.espn_ms)} ms</span>`,
        w.lints_flagged || '0',
        m ? `<span class="mono">Q${m.period ?? '?'} · ${m.plays ?? '?'} plays</span>` : '—'] };
    }));
  table('t-guards', ['Game', 'Period', 'Plays', 'Scores', 'Done', ''],
    (guards.marks ?? []).map((m) => ({ cells: [
      `<a href="/game/${esc(m.game_id)}" target="_blank"><span class="mono">${esc(m.game_id)}</span></a>`,
      m.period ?? '—', m.plays ?? '—', esc((m.scores ?? []).join('–') || '—'),
      m.completed ? 'yes' : 'no',
      `<button class="btn btn-sm btn-outline-danger" data-guard-reset="${esc(m.game_id)}" title="Purge this page + delete its high-water mark">Reset</button>`] })));
  document.querySelectorAll<HTMLButtonElement>('#t-guards [data-guard-reset]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      b.disabled = true;
      try {
        const r = await fetch(`/admin/api/purge-game?ids=${b.dataset.guardReset}`, { method: 'POST' });
        const j = writeResult.parse(await r.json());
        if (!r.ok || j.ok !== true) throw new Error(j.error ?? String(r.status));
        b.textContent = 'Reset ✓';
      } catch { b.textContent = 'Failed'; b.disabled = false; }
    }));
  const pinNote = pins.ok !== true ? `list unavailable: ${esc(pins.error ?? 'unknown error')}`
    : pins.truncated ? 'list truncated at the first 2000 pins' : '';
  table('t-overrides', ['Game', 'League', 'Source', 'Set by', 'Set at', ''],
    (pinNote ? [{ cells: [`<span class="pill crit">${pinNote}</span>`, '', '', '', '', ''] }] : []).concat((pins.overrides ?? []).map((o) => ({ cells: [
      `<a href="${o.league === 'nfl' ? '/nfl' : ''}/game/${esc(o.game_id)}" target="_blank"><span class="mono">${esc(o.game_id)}</span></a>`,
      esc(o.league), `<span class="mono">${esc(o.source ?? '?')}</span>`, esc(o.actor ?? '—'),
      o.set_at ? esc(new Date(o.set_at).toLocaleString()) : '—',
      `<button class="btn btn-sm btn-outline-danger" data-override-league="${esc(o.league)}" data-override-id="${esc(o.game_id)}" title="Remove the pin and purge the page">Remove</button>`] }))));
  document.querySelectorAll<HTMLButtonElement>('#t-overrides [data-override-id]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await fetch('/admin/api/source-override', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ league: b.dataset.overrideLeague, id: b.dataset.overrideId, source: null }) });
        const j = writeResult.parse(await r.json());
        if (!r.ok || j.ok !== true) throw new Error(j.error ?? String(r.status));
        b.textContent = j.purged === false ? 'Removed; purge failed' : j.queued ? 'Removed ✓ (page clears in a few minutes)' : 'Removed ✓';
      } catch { b.textContent = 'Failed'; b.disabled = false; }
    }));
  const fetchBy = new Map(d.lastFetch.map((f) => [String(f.game_id), f]));
  table('t-games', ['Game ID', 'Req 30m', 'p95 ms', 'Cache hit', 'Degraded', 'Failed', 'Last ESPN fetch'],
    d.gamesAgg.map((g) => {
      const last = fetchBy.get(String(g.game_id));
      return { attr: ` data-game="${esc(g.game_id)}"`, cells: [
      `<span class="mono">${esc(g.game_id)}</span>`, g.req_30m, fmt(g.p95_ms),
      g.cache_hit == null ? '—' : fmt(100 * g.cache_hit) + '%', g.degraded, g.failed,
      last ? `<span class="mono">${last.status ?? 'ERR'} · ${fmt(last.duration_ms)} ms</span>` : '—'] }; }));
  document.querySelectorAll<HTMLElement>('#t-games tbody tr[data-game]').forEach((tr) =>
    tr.addEventListener('click', () => loadPageDetail(tr.dataset.game).catch(() => {})));
}

async function loadPageDetail(gameId?: string) {
  if (!gameId) return;
  const d = await api('page', `?game_id=${encodeURIComponent(gameId)}`);
  const oc = { ok: 0, degraded: 0, failed: 0 };
  d.outcomes.forEach((o) => { if (o.outcome === 'ok' || o.outcome === 'degraded' || o.outcome === 'failed') oc[o.outcome] = o.n; });
  const latest = d.latest;
  element('page-detail').innerHTML =
    `<h6 class="admin-label">Page detail · game ${esc(gameId)}</h6><div class="card">` +
    `<div style="display:flex;justify-content:space-between;margin-bottom:8px"><b class="mono">game_id ${esc(gameId)}</b>` +
    (latest ? `<span class="pill ${latest.render_outcome === 'failed' ? 'crit' : 'warn'}">${esc(latest.render_outcome)}${latest.render_outcome === 'degraded' ? ' · salvageable' : ''}</span>` : '<span class="pill good">ok</span>') + '</div>' +
    `<div class="bars" id="pd-bars"></div><div class="legend" id="pd-legend"></div>` +
    `<h6 class="admin-label">Missing datasets · 24h</h6>` + (d.missing.length
      ? d.missing.map((m) => `<div class="kv"><span class="mono">${esc(m.dataset)}</span><b>${m.n} renders</b></div>`).join('')
      : '<p class="admin-muted">none</p>') +
    `<h6 class="admin-label">Related errors · 24h</h6>` + (d.errors.length
      ? d.errors.map((e) => `<div class="kv"><span>${esc(e.message).slice(0, 90)}</span><b>${hhmm(e.ts)}</b></div>`).join('')
      : '<p class="admin-muted">none</p>') + '</div>';
  segbar('pd-bars', 'pd-legend', [
    { n: 'ok', v: oc.ok, c: STATUS.good }, { n: 'degraded', v: oc.degraded, c: STATUS.warn },
    { n: 'failed', v: oc.failed, c: STATUS.crit }]);
}
