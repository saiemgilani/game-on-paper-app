import { assess, scoresFromTitle, type LiveView } from '../../utils/staleness';
import { api } from '../api';
import { S, control, element, esc, hhmm, line, table } from '../view';

// ---- staleness: ESPN live vs KV vs edge, per live game + the home page ----
const stHistory: { t: number; home: number; worst: number; drift: number }[] = [];   // in-memory only; last 40 probes
const sameScores = (a: number[], b: number[]) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
async function edgeProbe(path: string) {
  // same-origin GET, so cf-cache-status / age are readable; the page is
  // edge-cached so this is an observer, not a render, whenever it HITs.
  const r = await fetch(path, { cache: 'no-store' });
  return { status: r.headers.get('cf-cache-status'), age: Number(r.headers.get('age') ?? 0), scores: scoresFromTitle(await r.text()) };
}
async function probeStaleness() {
  const d = await api('staleness');
  const [home, ...pages] = await Promise.all(['/', ...d.games.map((g) => `/game/${g.id}`)].map((p) => edgeProbe(p).catch(() => null)));
  const kvAge = d.kvScoreboard.age;
  const rows = d.games.map((g, i) => {
    const pg = pages[i];
    const kvV = assess({ espn: g.espn, kvScoreboard: { view: g.kvScoreboard, age: kvAge } });
    const pgV = assess({ espn: g.espn, edge: pg });
    const v = assess({ espn: g.espn, kvScoreboard: { view: g.kvScoreboard, age: kvAge }, edge: pg });
    const pbpS = g.pbp?.state;
    const pbpDrift = !!pbpS && !sameScores(pbpS.scores, g.espn.scores);
    const hwDrift = g.highWater?.period != null && pbpS?.period != null && g.highWater.period < pbpS.period
                 || g.highWater?.plays != null && pbpS?.plays != null && g.highWater.plays > pbpS.plays;
    return { g, pg, why: v.why, behind: v.behind, drift: v.scoreDrift || pbpDrift, kvDrift: kvV.scoreDrift, pgDrift: pgV.scoreDrift, pbpDrift, hwDrift };
  });
  const worst = rows.reduce((m, r) => Math.max(m, r.behind), (home?.age ?? 0) + (kvAge ?? 0));
  stHistory.push({ t: Date.now(), home: (home?.age ?? 0) + (kvAge ?? 0), worst, drift: rows.filter((r) => r.drift).length });
  if (stHistory.length > 40) stHistory.shift();

  const fmtView = (v: LiveView | null) => v ? `${v.scores.join('-')} · Q${v.period ?? '?'} ${esc(v.clock ?? '')}` : '—';
  const pill = (ok: boolean, txt: string) => `<span class="pill ${ok ? 'good' : 'crit'}">${txt}</span>`;
  const homeRow = { attr: ' style="font-weight:600"', cells: ['<span class="mono">/</span> home', `${d.liveCount} live`, '—',
    kvAge == null ? pill(false, 'no timestamp') : `${kvAge}s old · ${d.kvScoreboard.games} games`,
    home ? `${esc(home.status ?? '?')} · age ${home.age}s` : '—', '—',
    `${(home?.age ?? 0) + (kvAge ?? 0)}s`, kvAge != null && kvAge > d.config.scoreboardRefresh ? pill(false, `KV past refresh (${d.config.scoreboardRefresh}s)`) : '' ] };
  table('t-stale', ['Game', 'ESPN scoreboard', 'ESPN pbp', 'KV scoreboard', 'Game page edge', 'Rendered score', 'Behind', 'Why'],
    [homeRow, ...rows.map(({ g, pg, why, behind, kvDrift, pgDrift, pbpDrift, hwDrift }) => ({ cells: [
      `<a href="/game/${esc(g.id)}" target="_blank">${esc(g.name)}</a>`,
      fmtView(g.espn),
      (g.pbp?.state ? `${g.pbp.state.scores.join('-')} · Q${g.pbp.state.period ?? '?'} · ${g.pbp.state.plays ?? '?'} plays · ${g.pbp.ms}ms` : pill(false, esc(g.pbp?.error ?? 'no pbp')))
        + (pbpDrift ? ' ' + pill(false, 'vs sb') : ''),
      (g.kvScoreboard ? fmtView(g.kvScoreboard) : pill(false, 'not in KV')) + (kvDrift ? ' ' + pill(false, 'drift') : ''),
      pg ? `${esc(pg.status ?? '?')} · age ${pg.age}s` : '—',
      (pg?.scores ? pg.scores.join('-') : '—') + (pgDrift ? ' ' + pill(false, 'drift') : ''),
      `${behind}s`,
      [ ...why.map((w) => `${esc(w.layer)} ${w.seconds}s`),
        hwDrift && g.highWater && g.pbp.state ? `hw Q${g.highWater.period}/${g.highWater.plays} vs pbp Q${g.pbp.state.period}/${g.pbp.state.plays}` : '',
        g.highWater ? `hw ${g.highWater.plays ?? '?'} plays${g.highWater.completed ? ' final' : ''}` : 'no hw' ].filter(Boolean).join(' · ') ] }))]);
  element('st-meta').textContent =
    `${new Date(d.at).toLocaleTimeString()} · refresh ${d.config.scoreboardRefresh}s / swr ${d.config.scoreboardRefresh * d.config.ttlMultiplier}s · worst ${worst}s · ${rows.filter((r) => r.drift).length} drifting`;
  line('c-stale', stHistory.map((h) => hhmm(h.t)), [
    { label: 'home', data: stHistory.map((h) => h.home) },
    { label: 'worst game', data: stHistory.map((h) => h.worst) },
    { label: 'games drifting', data: stHistory.map((h) => h.drift), borderColor: S[3] }]);
}
// On-demand by default: each probe is one real ESPN call. Auto opts into the
// shared 45s timer only while the box is ticked.
export async function refreshStaleness() {
  if (control('st-auto', HTMLInputElement).checked || stHistory.length === 0) await probeStaleness();
}
export function wireStaleness() {
  element('st-probe').addEventListener('click', () => probeStaleness().catch((e) => console.error(e)));
}
