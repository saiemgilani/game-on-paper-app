// The /admin Queries tab (the owner only): pick one of the API host's saved queries, read its rows 50 to a page,
// download them as CSV. The API is pages/admin/api/queries.ts. The pure half (cellText, toCsv, pageOf) is tested in
// test/adminQueries.test.ts; the DOM half builds every node with textContent, so a value from the logs is never HTML.
import { add, byId, el, fill } from './adminCustomersTab';

export const QUERY_PAGE_SIZE = 50;
export type QueryResult = { ok: true; name: string; title: string; columns: string[]; rows: unknown[][]; truncated: boolean };
type Refused = { ok: false; error?: string };

/** One value as the text a cell shows. */
export const cellText = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * RFC 4180 CSV. A text value a spreadsheet would run as a formula (it starts with = + - @, a tab or a return) gets a
 * leading apostrophe: paths, user agents and error messages in these tables are written by visitors. Numbers are
 * left alone, so a negative one stays a number.
 */
export function toCsv(columns: string[], rows: unknown[][]): string {
    const field = (v: unknown) => {
        const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : cellText(v);
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [columns, ...rows].map((r) => r.map(field).join(',')).join('\r\n') + '\r\n';
}

/** One page of `rows`, with the page number held inside what exists. */
export function pageOf<T>(rows: T[], page: number, size = QUERY_PAGE_SIZE): { rows: T[]; page: number; pages: number } {
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const at = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
    return { rows: rows.slice((at - 1) * size, at * size), page: at, pages };
}

// ---- the DOM half ----

let listed = false;
let shown: QueryResult | null = null;
let page = 1;
// the latest run asked for: an answer to an earlier one is dropped
let runAsk = 0;

const post = (body: unknown): Promise<any> => fetch('/admin/api/queries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json())
    .catch(() => ({ ok: false, error: 'network error: try again' }));

function note(text: string) {
    const n = byId('q-note');
    if (n) { n.textContent = text; n.hidden = !text; }
}

function render() {
    const r = shown;
    const view = pageOf(r?.rows ?? [], page);
    page = view.page;
    if (r) fill(byId('t-query'), r.columns, view.rows.map((row) => row.map(cellText)), 'No rows.');
    else byId('t-query')?.replaceChildren();
    const say = byId('q-page');
    if (say) say.textContent = r ? `${r.rows.length} rows${r.truncated ? ' (the first 1,000: the query returns more)' : ''} · page ${view.page} of ${view.pages}` : '';
    for (const [id, off] of [['q-prev', !r || view.page <= 1], ['q-next', !r || view.page >= view.pages], ['q-csv', !r?.rows.length]] as const) {
        const b = byId<HTMLButtonElement>(id);
        if (b) b.disabled = off;
    }
}

/** The tab's refresher: loads the list of queries until it has it. Results are never re-run on a timer. */
export async function refreshQueries(): Promise<void> {
    if (listed) return;
    const d: { ok: true; queries: { name: string; title: string }[] } | Refused = await post({});
    if (!d.ok) { note(d.error ?? 'The list of queries could not be loaded.'); return; }
    listed = true;
    note(d.queries.length ? '' : 'The API host has no saved queries.');
    const pick = byId('q-pick');
    pick?.replaceChildren(...d.queries.map((q) => {
        const o = el('option', q.title || q.name);
        o.value = q.name;
        return o;
    }));
}

async function run(name: string) {
    const ask = ++runAsk;
    const say = byId('q-page');
    if (say) say.textContent = 'running…';
    const d: QueryResult | Refused = await post({ name });
    if (ask !== runAsk) return;
    shown = d.ok ? d : null;
    page = 1;
    note(d.ok ? '' : d.error ?? 'The query could not be run.');
    render();
}

function download(r: QueryResult) {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([toCsv(r.columns, r.rows)], { type: 'text/csv' }));
    a.download = `${r.name}-${new Date().toISOString().slice(0, 10)}.csv`;
    add(document.body, a);
    a.click();
    a.remove();
    // after the click has started the download: revoking at once cancels it in some browsers
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function wireQueries() {
    const form = byId<HTMLFormElement>('q-form');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = String(new FormData(form).get('name') ?? '');
        if (name) run(name).catch(() => {});
    });
    byId('q-prev')?.addEventListener('click', () => { page--; render(); });
    byId('q-next')?.addEventListener('click', () => { page++; render(); });
    byId('q-csv')?.addEventListener('click', () => { if (shown) download(shown); });
}
