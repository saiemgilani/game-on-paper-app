import { selectElement } from './selectElement';

/** Reorder only rows already on the page. The API's focal metric, rank and cohort never change. */
export function compareLeaderValues(a: string | undefined, b: string | undefined, ascending: boolean): number {
    const x = a?.trim() ? Number(a) : NaN;
    const y = b?.trim() ? Number(b) : NaN;
    if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
    if (!Number.isFinite(y)) return -1;
    return ascending ? x - y : y - x;
}

export function setupLeaderTable(root: HTMLElement) {
    const win = root.ownerDocument.defaultView;
    const table = root.querySelector('table');
    const body = table?.tBodies[0];
    const search = root.querySelector<HTMLInputElement>('[data-leader-search]');
    const conference = selectElement(root, '[data-leader-conference]');
    const status = root.querySelector<HTMLElement>('[data-leader-status]');
    const headers = Array.from(root.querySelectorAll<HTMLTableCellElement>('th[data-order]'));
    const focal = headers.find(h => h.hasAttribute('aria-sort'));
    if (!win || !table || !body || !search || !conference || !status || !focal) return;

    const rows = Array.from(body.rows);
    const teams = rows.map(row => ({ row, name: row.querySelector('[data-team]')?.textContent?.toLowerCase() ?? '' }));
    const params = new URLSearchParams(win.location.search);
    search.value = (params.get('q') ?? '').slice(0, search.maxLength);
    const group = params.get('conference');
    if (group && Array.from(conference.options).some(o => o.value === group)) conference.value = group;
    // Respect the column picker, including browser-local hidden columns.
    let current = headers.find(h => h.dataset.order === params.get('lsort') && win.getComputedStyle(h).display !== 'none') ?? focal;
    let asc = current.dataset.order === params.get('lsort') && ['asc', 'desc'].includes(params.get('ldir') ?? '')
        ? params.get('ldir') === 'asc' : current.dataset.first === 'asc';

    const sync = () => {
        const url = new URL(win.location.href);
        const state = {
            lsort: current.dataset.order ?? '',
            ldir: asc ? 'asc' : 'desc',
            q: search.value.trim(),
            conference: conference.value,
        };
        for (const [key, value] of Object.entries(state)) {
            if (value) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        }
        win.history.replaceState(win.history.state, '', url);
    };

    const filter = () => {
        const term = search.value.trim().toLowerCase();
        let count = 0;
        for (const { row, name } of teams) {
            row.hidden = !name.includes(term) || (!!conference.value && row.dataset.conference !== conference.value);
            if (!row.hidden) count++;
        }
        status.textContent = `${count} of ${rows.length} rows · ${current.dataset.label}, ${asc ? 'ascending' : 'descending'}`;
    };

    const sort = () => {
        for (const header of headers) {
            if (header === current) header.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
            else header.removeAttribute('aria-sort');
        }
        const value = (r: HTMLTableRowElement) => r.cells[current.cellIndex]?.dataset.value;
        // Stable ties always use the original order, even after sorting other columns.
        const sorted = rows.toSorted((a, b) => compareLeaderValues(value(a), value(b), asc));
        if (sorted.some((r, i) => body.rows[i] !== r)) {
            const fragment = root.ownerDocument.createDocumentFragment();
            for (const row of sorted) fragment.appendChild(row);
            body.appendChild(fragment);
        }
        table.dispatchEvent(new win.Event('leader-sort'));
        filter();
    };
    root.querySelector('[data-leader-filters]')?.removeAttribute('hidden');
    for (const h of headers) {
        const button = h.querySelector('button');
        if (!button) continue;
        button.disabled = false;
        button.addEventListener('click', () => {
            asc = current === h ? !asc : h.dataset.first === 'asc';
            current = h;
            sort();
            sync();
        });
    }
    search.addEventListener('input', () => { filter(); sync(); });
    conference.addEventListener('change', () => { filter(); sync(); });
    sort();
}

/** Only carry presentation state into the next view. A fresh focal metric resets the sort. */
export function setupLeaderNavigation(root: HTMLElement) {
    const win = root.ownerDocument.defaultView;
    if (!win) return;
    const carry = (target: string, changeMetric: boolean) => {
        const url = new URL(target, win.location.href);
        const q = new URLSearchParams(win.location.search);
        for (const key of ['q', 'conference', 'hide', ...(changeMetric ? [] : ['lsort', 'ldir'])]) {
            const value = q.get(key);
            if (value) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        }
        return url.pathname + url.search;
    };
    for (const select of root.getElementsByTagName('select')) {
        if (!select.hasAttribute('data-leader-view')) continue;
        select.addEventListener('change', () => {
            const option = select.selectedOptions[0];
            if (option) option.value = carry(option.value, select.dataset.leaderView === 'metric');
        }, true); // before SELECT_NAV
    }
    root.querySelectorAll<HTMLAnchorElement>('a[data-leader-view]').forEach(a => {
        for (const event of ['click', 'auxclick', 'contextmenu']) {
            a.addEventListener(event, () => { a.href = carry(a.href, false); });
        }
    });
}
