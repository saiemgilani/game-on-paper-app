import { api } from '../api';
import { S, element, esc, fmt, hhmm, line, table } from '../view';

export async function refreshUpstream() {
  const d = await api('upstream');
  table('t-targets', ['Target', 'p50 ms', 'p95 ms', 'Success 24h', 'Calls'],
    d.targets.map((t) => ({ cells: [`<span class="mono">${esc(t.target)}</span>`, fmt(t.p50), fmt(t.p95), t.success == null ? '—' : fmt(100 * t.success, 2) + '%', t.total] })));
  line('c-fail', d.failures.map((f) => hhmm(f.h)), [
    { label: '5xx', data: d.failures.map((f) => f.s5xx), borderColor: S[1] },
    { label: 'timeout', data: d.failures.map((f) => f.timeouts), borderColor: S[3] },
    { label: '403/429 blocked', data: d.failures.map((f) => f.blocked ?? 0), borderColor: S[2] }]);
  table('t-slowest', ['When', 'Target', 'Game', 'ms', 'Status'],
    d.slowest.map((s) => ({ cells: [`<span class="mono">${hhmm(s.ts)}</span>`, `<span class="mono">${esc(s.target)}</span>`,
      s.game_id ? `<a href="/game/${esc(s.game_id)}" target="_blank">${esc(s.matchup ?? s.game_id)}</a>` : '—',
      fmt(s.duration_ms), s.status ?? '—'] })));
}

export async function refreshErrors() {
  const d = await api('errors');
  table('t-errgroups', ['Signature', 'Service', 'Game', 'Count', 'Last seen'],
    d.groups.map((g) => ({ cells: [esc(g.signature), esc(g.service),
      g.game_id ? `<a href="/game/${esc(g.game_id)}" target="_blank">${esc(g.matchup ?? g.game_id)}</a>` : '—',
      g.n, `<span class="mono">${hhmm(g.last_seen)}</span>`] })));
  element('err-recent').innerHTML = d.recent.slice(0, 5).map((e) =>
    `<div class="card" style="margin-bottom:10px"><div style="display:flex;justify-content:space-between"><span>[${esc(e.service)}] ${esc(e.message).slice(0, 120)}</span><b class="mono">${e.game_id ? `<a href="/game/${esc(e.game_id)}" target="_blank">${esc(e.matchup ?? e.game_id)}</a> · ` : ''}${hhmm(e.ts)}</b></div>${e.stack ? `<pre>${esc(e.stack).slice(0, 1200)}</pre>` : ''}</div>`).join('');
}

export async function refreshTraffic() {
  const d = await api('traffic');
  table('t-routes', ['Route', 'Req', 'p95 ms'], d.routes.map((r) => ({ cells: [`<span class="mono">${esc(r.route_pattern)}</span>`, r.n, fmt(r.p95)] })));
  table('t-ips', ['IP', 'Req', '4xx'], d.ips.map((r) => ({ cells: [`<span class="mono">${esc(r.ip)}</span>`, r.n, r.c4xx] })));
  element('t-vitals').innerHTML = d.vitals.map((v) =>
    `<div class="kv"><span>${esc(v.name)}</span><b>${fmt(v.p75, v.name === 'CLS' ? 3 : 0)}${v.name === 'CLS' ? '' : ' ms'}</b></div>`).join('') || '<p class="admin-muted">no vitals yet</p>';
}

export async function refreshSystem() {
  const d = await api('system');
  const services = [...new Set(d.series.map((r) => r.service))];
  const labels = [...new Set(d.series.map((r) => r.m))].sort();
  line('c-mem', labels.map(hhmm), services.map((svc, i) => {
    const vals = Object.fromEntries(d.series.filter((r) => r.service === svc).map((r) => [r.m, r.rss_mb]));
    return { label: svc + ' rss', data: labels.map((l) => Math.round(vals[l] ?? 0)), borderColor: S[i % 4] };
  }));
}
