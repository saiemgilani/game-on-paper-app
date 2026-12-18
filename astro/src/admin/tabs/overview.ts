import { api } from '../api';
import { S, element, esc, fmt, hhmm, line, segbar, table } from '../view';

export async function refreshOverview() {
  const d = await api('overview');
  const total = d.statusMix.reduce((a, s) => a + s.n, 0) || 1;
  const errs = d.statusMix.filter((s) => s.klass === 5).reduce((a, s) => a + s.n, 0);
  const lastMin = d.reqPerMin.at(-1)?.n ?? 0;
  element('ov-tiles').innerHTML =
    `<div class="tile"><span>Requests / min</span><b>${lastMin}</b></div>` +
    `<div class="tile"><span>HTTP 5xx rate 1h</span><b>${fmt(100 * errs / total, 2)} %</b></div>` +
    `<div class="tile"><span>ESPN success 1h</span><b>${d.espn.total ? fmt(100 * (d.espn.oks ?? 0) / d.espn.total, 1) + ' %' : '—'}</b></div>` +
    `<div class="tile"><span>Telemetry buffered / dropped</span><b>${d.telemetry.buffered} / ${d.telemetry.dropped}</b></div>`;
  line('c-reqs', d.reqPerMin.map((r) => hhmm(r.m)), [{ label: 'req/min', data: d.reqPerMin.map((r) => r.n) }]);
  line('c-pct', d.pct.map((r) => hhmm(r.b)), [
    { label: 'p50', data: d.pct.map((r) => r.p50 == null ? null : Math.round(r.p50)) },
    { label: 'p95', data: d.pct.map((r) => r.p95 == null ? null : Math.round(r.p95)) },
    { label: 'p99', data: d.pct.map((r) => r.p99 == null ? null : Math.round(r.p99)) }]);
  segbar('statusbars', 'statuslegend', d.statusMix.map((s, i) => ({ n: s.klass + 'xx', v: s.n, c: S[i % 4] })));
  element('ov-services').innerHTML = d.services.map((s) => {
    const fresh = Date.now() - new Date(s.ts).getTime() < 90000;
    return `<div class="kv"><span><span class="pill ${fresh ? 'good' : 'crit'}">${fresh ? 'up' : 'stale'}</span> ${esc(s.service)}</span><b>rss ${fmt(s.rss_mb)} MB · cpu ${fmt(s.cpu_pct)}%</b></div>`;
  }).join('');
  element('asof').textContent = new Date().toLocaleTimeString() + ' · refresh 45s';
}


// actors: a named account's username, svc:<user> for scripts (basic auth), and the
// pre-accounts shared login, whose rows keep the literal 'admin-cookie'
function actorLabel(actor: string | null) {
  if (!actor) return '—';
  if (actor === 'admin-cookie') return 'shared login (before accounts)';
  if (actor.startsWith('svc:')) return `service account (${actor.slice(4)})`;
  return actor;
}

export async function refreshAudit() {
  const d = await api('audit');
  table('t-audit', ['When', 'Actor', 'Action', 'Detail', 'OK'],
    (d.recent ?? []).map((a) => ({ cells: [`<span class="mono">${hhmm(a.ts)}</span>`,
      esc(actorLabel(a.actor)), esc(a.action), esc(a.detail ?? ''), a.ok === false ? '✗' : '✓'] })));
}
