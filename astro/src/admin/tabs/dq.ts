import { api } from '../api';
import { element, esc, fmt, hhmm, table } from '../view';

export async function refreshDq() {
  const d = await api('dq');
  table('t-dqscore', ['Stat', 'Rows', 'Exact', '|Δ| ≤ 2', 'Mean Δ', 'Median Δ', 'Worst |Δ|'],
    d.scorecard.map((r) => ({ cells: [`<span class="mono">${esc(r.stat)}</span>`, r.n,
      fmt(100 * r.exact / r.n, 0) + '%', fmt(100 * r.close / r.n, 0) + '%', r.mean_delta, r.median_delta, r.worst] })));
  table('t-dqlints', ['Lint', 'Games flagged', 'Total', 'Last seen'],
    d.lints.map((r) => ({ cells: [`<span class="mono">${esc(r.stat)}</span>`, r.games_flagged, r.total, `<span class="mono">${hhmm(r.last_seen)}</span>`] })));
  table('t-dqver', ['sdv-py', 'Stat', 'Games', 'Mean Δ'],
    d.by_version.map((r) => ({ cells: [`<span class="mono">${esc(r.sdv_py_version ?? '?')} @ ${esc((r.sdv_py_sha || '?').slice(0, 8))}</span>`, `<span class="mono">${esc(r.stat)}</span>`, r.n, r.mean_delta] })));
  table('t-dqgames', ['Game', 'Σ|Δ|', 'Stats off', 'Checked', 'sdv-py'],
    d.worst_games.map((g) => ({ attr: ` data-game="${esc(g.game_id)}" style="cursor:pointer"`, cells: [
      `<a href="/game/${esc(g.game_id)}" target="_blank">${esc(g.matchup ?? g.game_id)}</a>`,
      g.total_abs_delta, g.stats_off, `<span class="mono">${hhmm(g.checked_at)}</span>`,
      `<span class="mono">${esc((g.sdv_py_sha || '?').slice(0, 8))}</span>`] })));
  [...document.querySelectorAll<HTMLElement>('#t-dqgames tr[data-game]')].forEach((tr) =>
    tr.addEventListener('click', () => loadDqDetail(tr.dataset.game).catch(() => {})));
}

async function loadDqDetail(gameId?: string) {
  if (!gameId) return;
  const d = await api('dq', `?game_id=${encodeURIComponent(gameId)}`);
  const el = element('dq-detail');
  el.innerHTML = `<h6 class="admin-label">Game ${esc(gameId)}</h6><div class="card twrap"><table class="table table-sm mb-0" id="t-dqdetail"></table></div>`;
  table('t-dqdetail', ['Team', 'Stat', 'Ours', 'ESPN', 'Δ'],
    d.game.map((r) => ({ cells: [esc(r.team_id ?? '—'), `<span class="mono">${esc(r.stat)}</span>`, r.ours, r.espn ?? '—', r.delta ?? '—'] })));
}
