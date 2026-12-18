import Chart from 'chart.js/auto';
import { escapeHtml as esc } from '../utils/misc';
export { esc };

export function element(id: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error('Missing dashboard element #' + id);
  return el;
}

export function control<T extends Node>(id: string, kind: { new(): T }): T {
  const node: Node = element(id);
  if (!(node instanceof kind)) throw new Error('Unexpected dashboard control #' + id);
  return node;
}

type Cell = string | number | null | { v: string; cls: string };
type Row = { attr?: string; cells: Cell[] };
type Series = { label: string; data: (number | null)[]; borderColor?: string };

export const S = ['#4d8df0', '#c97a20', '#1d9e7c', '#a95cc6'];
export const STATUS = { good: '#3fae72', warn: '#d9a441', crit: '#e05561' };
const DARK = matchMedia('(prefers-color-scheme: dark)').matches;
const TICK = DARK ? '#98a1ad' : '#6c757d';
const GRID = DARK ? '#232933' : '#eceff2';
const charts = new Map<string, Chart<'line'>>();

export const fmt = (x: number | string | null | undefined, d = 0) => (x == null ? '—' : Number(x).toFixed(d));
export const hhmm = (t: string | number) => new Date(t).toTimeString().slice(0, 5);

export function line(id: string, labels: string[], datasets: Series[]) {
  charts.get(id)?.destroy();
  const chart = new Chart(control(id, HTMLCanvasElement), {
    type: 'line',
    data: { labels, datasets: datasets.map((d, i) => ({ ...d, borderColor: d.borderColor ?? S[i % 4], backgroundColor: 'transparent', pointRadius: 0, borderWidth: 2, tension: 0.25 })) },
    options: { animation: false, plugins: { legend: { labels: { color: TICK } } },
      scales: { x: { ticks: { color: TICK, maxTicksLimit: 8 }, grid: { color: GRID } },
                y: { ticks: { color: TICK }, grid: { color: GRID }, beginAtZero: true } } },
  });
  charts.set(id, chart);
}
// A cell is HTML, or `{ v, cls }` when it also needs a class on the <td>
// (the QA tab shades its counts).
export function table(el: string, head: string[], rows: Row[]) {
  const cell = (c: Cell, i: number) => {
    const cls = [i ? 'num' : '', c !== null && typeof c === 'object' ? c.cls : ''].filter(Boolean).join(' ');
    return `<td${cls ? ` class="${cls}"` : ''}>${c !== null && typeof c === 'object' ? c.v : c}</td>`;
  };
  element(el).innerHTML =
    '<thead><tr>' + head.map((h, i) => `<th${i ? ' class="num"' : ''}>${h}</th>`).join('') + '</tr></thead>' +
    '<tbody>' + rows.map((r) => `<tr${r.attr ?? ''}>` + r.cells.map(cell).join('') + '</tr>').join('') + '</tbody>';
}
export function segbar(el: string, legEl: string, parts: { v: number; c: string; n: string }[]) {
  const total = parts.reduce((a, p) => a + p.v, 0) || 1;
  element(el).innerHTML = parts.map((p) => `<div style="flex:${Math.max(p.v, 0.001)};background:${p.c}" title="${p.n}: ${p.v}"></div>`).join('');
  element(legEl).innerHTML = parts.map((p) => `<span><i style="background:${p.c}"></i>${p.n} ${(100 * p.v / total).toFixed(1)}%</span>`).join('');
}
