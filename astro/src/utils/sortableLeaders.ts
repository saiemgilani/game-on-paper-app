import { selectElement } from './selectElement';

export function compareLeaderValues(a: string | undefined, b: string | undefined, ascending: boolean): number {
    const x = a?.trim() ? Number(a) : NaN;
    const y = b?.trim() ? Number(b) : NaN;
    if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
    if (!Number.isFinite(y)) return -1;
    return ascending ? x - y : y - x;
}

/**
 * A column's ranks as schedule strength numbers them: one more than the rows strictly better, whichever way the rows
 * run, so reversing a sort never makes the worst team first. Shared places read T-3, a missing value "-".
 */
export function leaderRanks(values: (string | undefined)[], lowFirst: boolean): string[] {
    const sorted = values.toSorted((a, b) => compareLeaderValues(a, b, lowFirst));
    return values.map(v => {
        if (!v?.trim() || !Number.isFinite(Number(v))) return '-';
        const same = (o: string | undefined) => compareLeaderValues(o, v, lowFirst) === 0;
        const first = sorted.findIndex(same);
        return `${sorted.findLastIndex(same) === first ? '' : 'T-'}${first + 1}`;
    });
}

/** How many rows show, and what they are sorted by. */
export const leaderStatus = (shown: number, of: number, label: string | undefined, ascending = false) =>
    `${shown} of ${of} rows · ${label}, ${ascending ? 'ascending' : 'descending'}`;

/** Shows a control the page sent hidden, whether or not HoldSpace.astro kept its place. */
const reveal = (el: Element | null) => { el?.removeAttribute('hidden'); el?.classList.remove('invisible'); };

// Keep the reader's text unchanged in the field and URL. Only the
// comparison key folds initials, apostrophes and typographic separators.
const searchKey = (text: string) => text.toLowerCase().replace(/[.’']/g, '').replace(/[-–—]/g, ' ');

/**
 * Reorder only rows already on the page. A board with `data-rerank` holds every row of its cohort, so its Rk cells
 * follow the sorted column; any other board keeps the API's focal ranks.
 */
export function setupLeaderTable(root: HTMLElement) {
    const win = root.ownerDocument.defaultView;
    const table = root.querySelector('table');
    const body = table?.tBodies[0];
    const search = root.querySelector<HTMLInputElement>('[data-leader-search]');
    const conference = selectElement(root, '[data-leader-conference]');
    const status = root.querySelector<HTMLElement>('[data-leader-status]');
    const headers = Array.from(root.querySelectorAll<HTMLTableCellElement>('th[data-order]'));
    const focal = headers.find(h => h.hasAttribute('aria-sort'));
    if (!win || !table || !body || !search || !status || !focal) return;

    const clear = root.querySelector<HTMLButtonElement>('[data-clear-leaders]');
    const rows = Array.from(body.rows);
    const rankColumn = headers.find(h => h.dataset.order === 'rank')?.cellIndex ?? -1;
    const focalRanks = rows.map(row => row.cells[rankColumn]?.textContent.trim() ?? '');
    const rankedBy = 'rerank' in root.dataset && rankColumn >= 0 ? root.querySelector('[data-ranked-by]') : null;
    const names = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
    const entries = rows.map(row => ({
        row, name: searchKey(Array.from(row.querySelectorAll('[data-player], [data-team]'), c => c.textContent.trim()).join(' ')),
    }));
    const params = new URLSearchParams(win.location.search);
    search.value = (params.get('q') ?? '').slice(0, search.maxLength);
    const group = params.get('conference');
    if (conference && group && Array.from(conference.options).some(o => o.value === group)) conference.value = group;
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
            conference: conference?.value ?? '',
        };
        for (const [key, value] of Object.entries(state)) {
            if (value) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        }
        try {
            win.history.replaceState(win.history.state, '', url);
            delete root.dataset.leaderUnsynced;
        } catch (error) {
            // Mobile browsers can throttle history during rapid typing.
            // Keep the rendered state usable and try again on the next edit.
            if (!(error instanceof win.DOMException && error.name === 'SecurityError')) throw error;
            root.dataset.leaderUnsynced = '';
            status.textContent += ' · Address bar could not be updated.';
        }
    };

    const filter = () => {
        const term = search.value.trim();
        const words = searchKey(term).split(/\s+/).filter(Boolean);
        let count = 0;
        for (const { row, name } of entries) {
            const matches = !term || (words.length > 0 && words.every(word => name.includes(word)));
            row.hidden = !matches || (!!conference?.value && row.dataset.conference !== conference.value && row.dataset.group !== conference.value);
            if (!row.hidden) count++;
        }
        if (clear) clear.hidden = !term && !conference?.value;
        status.textContent = leaderStatus(count, rows.length, current.dataset.label, asc);
    };

    const mobile = root.querySelector<HTMLElement>('[data-mobile-sort]');
    const picker = selectElement(root, '[data-sort-column]');
    const scroller = root.querySelector<HTMLElement>('.leader-scroll');
    const updateChoices = () => {
        if (!picker) return;
        for (const option of Array.from(picker.options)) {
            const header = headers.find(h => h.dataset.order === option.value);
            const hidden = !header || win.getComputedStyle(header).display === 'none';
            if (option.hidden !== hidden) option.hidden = hidden;
            if (option.disabled !== hidden) option.disabled = hidden;
        }
        if (picker.value !== current.dataset.order) picker.value = current.dataset.order ?? '';
    };
    const revealColumn = () => {
        if (!mobile || !scroller || !mobile.getClientRects().length) return;
        // Move only the horizontal table viewport. Keep the page and keyboard focus in place.
        const sticky = headers.find(h => h.hasAttribute('data-sticky'));
        if (!sticky || current.cellIndex <= sticky.cellIndex) scroller.scrollLeft = 0;
        else scroller.scrollLeft += current.getBoundingClientRect().left - scroller.getBoundingClientRect().left - sticky.offsetWidth;
    };
    const sort = () => {
        for (const header of headers) {
            if (header === current) header.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
            else header.removeAttribute('aria-sort');
        }
        const key = current.dataset.order;
        const column = current.cellIndex;
        const text = key === 'player' || key === 'team' || key === 'conference';
        const value = (r: HTMLTableRowElement, i: number) => {
            const cell = r.cells[column];
            if (key === 'conference') return r.dataset.conference;
            // The server labels ties T-1, T-3, etc. Compare those as ranks and keep the server's tiebreaker.
            if (key === 'rank') return focalRanks[i].replace(/^T-/, '');
            return text ? cell?.textContent.trim() : cell?.dataset.value;
        };
        const values = new Map(rows.map((row, i) => [row, value(row, i)]));
        const compare = (a?: string, b?: string) => {
            if (!text) return compareLeaderValues(a, b, asc);
            if (!a || !b) return Number(!a) - Number(!b);
            return asc ? names.compare(a, b) : names.compare(b, a);
        };
        // Stable ties always use the original order, even after sorting other columns.
        const sorted = rows.toSorted((a, b) => compare(values.get(a), values.get(b)));
        if (sorted.some((r, i) => body.rows[i] !== r)) {
            const fragment = root.ownerDocument.createDocumentFragment();
            for (const row of sorted) fragment.appendChild(row);
            body.appendChild(fragment);
        }
        if (rankedBy) {
            // Names and Rk have no order of merit of their own, so the opening stat's ranks come back.
            const own = !text && key !== 'rank' && current !== focal;
            const ranks = own ? leaderRanks(rows.map(row => values.get(row)), current.dataset.first === 'asc') : focalRanks;
            rows.forEach((row, i) => { row.cells[rankColumn].textContent = ranks[i]; });
            rankedBy.textContent = (own ? current : focal).dataset.label ?? '';
        }
        table.dispatchEvent(new win.Event('leader-sort'));
        updateChoices();
        filter();
    };
    reveal(root.querySelector('[data-leader-filters]'));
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
    if (mobile && picker) {
        reveal(mobile);
        picker.addEventListener('change', () => {
            const next = headers.find(h => h.dataset.order === picker.value);
            if (!next) return;
            current = next;
            asc = current.dataset.first === 'asc';
            sort();
            sync();
            revealColumn();
        });
        mobile.querySelector('button')?.addEventListener('click', () => {
            asc = !asc;
            sort();
            sync();
            revealColumn();
        });
        onColumnChange(root, updateChoices);
        // The inline picker restores this tab's columns first on Back.
        win.addEventListener('pageshow', event => { if (event.persisted) updateChoices(); });
    }
    clear?.addEventListener('click', () => {
        search.value = '';
        if (conference) conference.value = '';
        filter();
        sync();
        search.focus();
    });
    search.addEventListener('input', () => { filter(); sync(); });
    search.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !search.value || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        search.value = '';
        filter();
        sync();
    });
    conference?.addEventListener('change', () => { filter(); sync(); });
    sort();
    if (params.has('lsort')) revealColumn();
    // A shared link may name a companion the receiver has hidden or cannot
    // access. Keep the copied view consistent with the actual active column.
    if ((params.has('lsort') || params.has('ldir'))
        && (params.get('lsort') !== current.dataset.order || params.get('ldir') !== (asc ? 'asc' : 'desc'))) sync();
}

/** Filter only options rendered for this viewer. Keep their destinations
 * intact and the native selector usable when JavaScript is unavailable. */
function setupMetricFilter(root: HTMLElement) {
    const field = root.querySelector<HTMLElement>('[data-metric-filter]');
    const input = field?.querySelector('input');
    const status = field?.querySelector('[role=status]');
    const menu = selectElement(root, '[data-leader-view="metric"]');
    if (!field || !input || !status || !menu) return;
    // Keep the option itself. Navigation can append view state to its URL.
    const selected = menu.selectedOptions[0];
    const terms = (text: string) => text.toLowerCase().replaceAll('/', ' per ')
        .replace(/%|\bpct\b/g, ' percent ').trim().replace(/\s+/g, ' ');
    const groups = Array.from(menu.querySelectorAll('optgroup'), group => ({
        group, options: Array.from(group.children, option => ({
            option, label: terms(group.label + ' ' + option.textContent),
        })),
    }));
    if (!groups.length) return;
    reveal(field);
    let previous = '';
    const filter = () => {
        const query = terms(input.value);
        if (query === previous) return;
        previous = query;
        const words = query.split(' ');
        const visible = [];
        let count = 0;
        for (const { group, options } of groups) {
            const matches = options.filter(({ label }) => words.every(word => label.includes(word)));
            if (!matches.length) continue;
            group.replaceChildren(...matches.map(({ option }) => option));
            visible.push(group);
            count += matches.length;
        }
        menu.replaceChildren(...visible);
        if (selected && menu.contains(selected)) selected.selected = true;
        else menu.selectedIndex = -1;
        if (menu.selectedIndex < 0) {
            const prompt = root.ownerDocument.createElement('option');
            prompt.textContent = count ? 'Choose a metric' : 'No metrics found';
            prompt.disabled = true;
            menu.add(prompt, 0);
            menu.selectedIndex = 0;
        }
        menu.disabled = count === 0;
        status.textContent = input.value.trim() ? count + (count === 1 ? ' metric' : ' metrics') : '';
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === 'Escape' && input.value) {
            event.preventDefault();
            input.value = '';
            filter();
        } else if (event.key === 'Enter' && input.value.trim() && !menu.disabled) {
            event.preventDefault();
            menu.focus();
        }
    });
    // Back can restore an input value without firing an input event.
    root.ownerDocument.defaultView?.addEventListener('pageshow', event => {
        filter();
        // A native select can keep the destination chosen before Back.
        if (event.persisted && selected && menu.contains(selected) && !selected.selected) selected.selected = true;
    });
    filter();
}

// Read the rendered controls. A stale URL can name a hidden column or
// a group that the current season does not offer.
function localOrder(root: HTMLElement) {
    const sorted = root.querySelector<HTMLElement>('th[aria-sort]');
    const params = new URLSearchParams();
    const query = root.querySelector<HTMLInputElement>('[data-leader-search]')?.value.trim();
    if (query) params.set('q', query);
    if (sorted?.dataset.order) {
        params.set('lsort', sorted.dataset.order);
        params.set('ldir', sorted.getAttribute('aria-sort') === 'ascending' ? 'asc' : 'desc');
    }
    return params;
}

function hiddenLeaderColumns(root: HTMLElement) {
    const hidden = root.querySelectorAll<HTMLInputElement>('[data-columns-list] input[data-key]:not(:checked):not(:disabled)');
    return Array.from(hidden, box => box.dataset.key!);
}

// Copy only the rendered board and its display choices. Never forward preview tokens,
// admin overrides, tracking parameters or an inaccessible metric from a stale URL.
function setupBoardCopy(root: HTMLElement, win: Window) {
    const button = root.querySelector<HTMLButtonElement>('[data-copy-board]');
    const fallback = root.querySelector<HTMLInputElement>('[data-board-link]');
    const status = root.querySelector<HTMLElement>('[data-copy-status]');
    const active = root.querySelector<HTMLAnchorElement>('a[data-leader-view="view"][aria-current]');
    if (!button || !fallback || !status || !active) return;
    const base = new URL(active.href);
    // A clipboard permission prompt can outlive this view or another copy.
    let revision = 0;
    const reset = () => { revision++; status.textContent = ''; fallback.hidden = true; };
    reveal(button);
    const boardUrl = () => {
        const url = new URL(base.pathname, win.location.origin);
        for (const key of ['season', 'view', 'from', 'sort']) {
            const value = base.searchParams.get(key);
            if (value) url.searchParams.set(key, value);
        }
        const conference = selectElement(root, '[data-leader-conference]')?.value;
        if (conference) url.searchParams.set('conference', conference);
        for (const [key, value] of localOrder(root)) url.searchParams.set(key, value);
        // Even a fully visible board should override the recipient's local layout.
        url.searchParams.set('hide', hiddenLeaderColumns(root).join('.'));
        return url;
    };
    const save = root.querySelector<HTMLButtonElement>('[data-save-board]');
    const open = root.querySelector<HTMLAnchorElement>('[data-open-board]');
    const remove = root.querySelector<HTMLButtonElement>('[data-remove-board]');
    if (save && open && remove) {
        // Store only presentation parameters. Rebuild on the current league and
        // surface so storage can never supply a destination or an override.
        const key = 'gop:team-leaders:' + base.pathname.replace(/^\/preview\//, '/');
        const name = open.querySelector('[data-saved-name]');
        // Read titles from the current menu before the metric search narrows it.
        const labels = new Map(Array.from(root.querySelectorAll<HTMLOptionElement>('option[data-metric]'),
            option => [option.dataset.metric, option.textContent]));
        let previous: string | null | undefined;
        const showSaved = () => {
            const stored = win.localStorage.getItem(key);
            if (stored === previous) return false;
            previous = stored;
            const params = new URLSearchParams(stored ?? '');
            const url = new URL(base.pathname, win.location.origin);
            for (const field of ['season', 'view', 'from', 'sort', 'q', 'conference', 'lsort', 'ldir', 'hide']) {
                const value = params.get(field);
                if (value !== null) url.searchParams.set(field, value);
            }
            url.hash = 'leader-controls';
            // A board always has an ordering column. Treat an empty
            // value like a missing key without rewriting storage on load.
            const saved = Boolean(params.get('lsort')?.trim());
            if (saved) open.href = url.href;
            else {
                open.removeAttribute('href');
                if (name) name.textContent = '';
            }
            if (name && saved) {
                const season = params.get('season') ?? '';
                const view = /^\d{4}$/.test(season) ? season : params.get('view') === 'programs'
                    ? (base.pathname.includes('/nfl/') ? 'Franchises' : 'Programs') : 'All-Time';
                const metric = labels.get(params.get('sort') ?? '');
                const groups = selectElement(root, '[data-leader-conference]')?.options;
                // The same CFB tier code changes names between seasons.
                const group = groups && season === (base.searchParams.get('season') ?? '')
                    ? Array.from(groups).find(option => option.value === params.get('conference')) : undefined;
                const query = params.get('q')?.trim().slice(0, 80);
                // Describe a local order only when its column is available here.
                const column = Array.from(root.querySelectorAll<HTMLElement>('th[data-order]'))
                    .find(h => h.dataset.order === params.get('lsort'))?.dataset.label;
                const dir = params.get('ldir');
                const order = column && (dir === 'asc' || dir === 'desc')
                    ? column + (dir === 'asc' ? ', ascending' : ', descending') : '';
                name.textContent = ' (' + [view, metric, group?.textContent, query && '“' + query + '”', order].filter(Boolean).join(' / ') + ')';
            }
            const active = root.ownerDocument.activeElement;
            if (!saved && (active === open || active === remove)) save.focus();
            open.hidden = remove.hidden = !saved;
            save.textContent = saved ? 'Replace saved board' : 'Save on this device';
            return true;
        };
        let storageFailed = false;
        const reportConflict = () => {
            storageFailed = false;
            status.textContent = open.hidden ? 'Saved board removed in another tab. Save again to keep this view.'
                : 'Saved board changed in another tab. Review it before trying again.';
        };
        const update = (action?: 'save' | 'remove' | 'open') => {
            try {
                // A resumed tab can accept a click before a queued storage
                // event. Refresh the displayed board before replacing it.
                const hadBoard = !open.hidden;
                if (action && showSaved() && (hadBoard || !open.hidden)) return reportConflict();
                if (action === 'open') return !open.hidden;
                const intended = action === 'save' ? boardUrl().search : null;
                if (intended !== null) win.localStorage.setItem(key, intended);
                else if (action === 'remove') win.localStorage.removeItem(key);
                const changed = showSaved();
                // Another tab may already have superseded this write. Only
                // confirm the action if the board we just displayed agrees.
                if (action && previous !== intended) return reportConflict();
                if (action) status.textContent = action === 'save' ? 'Board saved on this device' : 'Saved board removed';
                // A change in another tab supersedes our save confirmation.
                // Don't dismiss a selected copy link while the user still needs it.
                else if ((changed || storageFailed) && fallback.hidden) status.textContent = '';
                storageFailed = false;
                if (action === 'remove') save.focus();
            } catch {
                // A successful read must clear this error even when the saved URL is unchanged.
                storageFailed = true;
                if (fallback.hidden) status.textContent = 'Device storage unavailable. Copy the board link instead.';
            }
        };
        const checkOpen = (event: MouseEvent) => {
            if (event.type === 'auxclick' && event.button !== 1) return;
            if (!update('open')) event.preventDefault();
        };
        open.addEventListener('click', checkOpen);
        open.addEventListener('auxclick', checkOpen);
        win.addEventListener('focus', () => update());
        reveal(save);
        update();
        save.addEventListener('click', () => update('save'));
        remove.addEventListener('click', () => update('remove'));
        win.addEventListener('storage', event => { if (event.key === null || event.key === key) update(); });
        // A thawed tab can resume without another visibility transition.
        root.ownerDocument.addEventListener('resume', () => update());
        // A suspended phone tab can miss changes without a history navigation.
        root.ownerDocument.addEventListener('visibilitychange', () => {
            if (root.ownerDocument.visibilityState === 'visible') update();
        });
        // Back may restore a document that missed a replacement or removal in another view.
        win.addEventListener('pageshow', event => { if (event.persisted) { reset(); update(); } });
    }
    button.addEventListener('click', async () => {
        reset();
        const request = revision;
        const url = boardUrl();
        try {
            await win.navigator.clipboard.writeText(url.href);
            if (request === revision) status.textContent = 'Board link copied';
        } catch {
            if (request !== revision) return;
            fallback.value = url.href;
            fallback.hidden = false;
            fallback.select();
            status.textContent = 'Copy the selected link';
        }
    });
    root.addEventListener('input', reset);
    root.addEventListener('change', reset);
    root.addEventListener('click', e => { if (e.target !== button && e.target !== fallback) reset(); }, true);
}

// Reordering does not change the ranking metric. Use the sorted companion
// when it is a supported axis. Otherwise prefer the first visible comparison.
function setupSeasonChart(root: HTMLElement, win: Window) {
    const chart = root.querySelector<HTMLAnchorElement>('[data-chart-board]');
    const label = chart?.querySelector('[data-chart-axis]');
    if (!chart || !label) return;
    const fallback = chart.querySelector<HTMLElement>('[data-chart-default]');
    // Keep the server's comparison preference even when it differs from column order.
    const axes: string[] = JSON.parse(chart.dataset.axes!);
    const byKey = new Map(Array.from(root.querySelectorAll<HTMLElement>('th[data-order]'), h => [h.dataset.order!, h]));
    const headers = axes.map(key => byKey.get(key)).filter((h): h is HTMLElement => !!h);
    const update = () => {
        const visible = headers.filter(h => win.getComputedStyle(h).display !== 'none');
        if (fallback && fallback.hidden !== (visible.length > 0)) fallback.hidden = visible.length > 0;
        const chosen = visible.find(h => h.hasAttribute('aria-sort')) ?? visible[0] ?? headers[0];
        if (!chosen) return;
        const url = new URL(chart.href);
        if (url.searchParams.get('y') !== chosen.dataset.order) {
            url.searchParams.set('y', chosen.dataset.order!);
            chart.href = url.href;
        }
        if (label.textContent !== chosen.dataset.label) label.textContent = chosen.dataset.label!;
    };
    root.querySelector('#team-leaders')?.addEventListener('leader-sort', update);
    onColumnChange(root, update);
    win.addEventListener('pageshow', update);
    update();
}

/** Only carry presentation state into the next view. A fresh focal metric resets the sort. */
export function setupLeaderNavigation(root: HTMLElement) {
    const win = root.ownerDocument.defaultView;
    if (!win) return;
    setupMetricFilter(root);
    setupBoardCopy(root, win);
    setupSeasonChart(root, win);
    const original = root.querySelector<HTMLAnchorElement>('[data-original-board]');
    if (original) {
        const base = original.href;
        const columns = new Map<string, string>(JSON.parse(original.dataset.columns!));
        const slugs = new Map<string, string>(JSON.parse(original.dataset.slugs!));
        const update = () => {
            const url = new URL(base);
            const group = selectElement(root, '[data-leader-conference]')?.value ?? '';
            const slug = slugs.get(group);
            if (slug) url.searchParams.set(group === 'p4' || group === 'g6' ? 'tier' : 'conference', slug);
            // Only forward hidden headings recognized by the original board.
            const hidden = new URLSearchParams(win.location.search).get('hide') ?? '';
            url.searchParams.set('hide', hidden.split('.').map(key => columns.get(key)).filter(Boolean).join('.'));
            // The original board has no local sort or team search. Keep
            // these in a fragment for the return trip, outside its API request.
            const state = localOrder(root);
            const extra = hiddenLeaderColumns(root).filter(key => !columns.has(key));
            if (extra.length) state.set('hide', extra.join('.'));
            if (state.size) url.hash = 'leaders?' + state;
            original.href = url.href;
        };
        update();
        for (const event of ['focus', 'click', 'auxclick', 'contextmenu']) original.addEventListener(event, update);
    }
    const carry = (target: string, changeMetric: boolean) => {
        const url = new URL(target, win.location.href);
        const q = new URLSearchParams(win.location.search);
        // Mobile history throttling leaves the URL one or more edits behind.
        // Use the rendered state until the next successful history update.
        if (root.querySelector('[data-leader-unsynced]')) {
            const state = localOrder(root);
            const group = selectElement(root, '[data-leader-conference]')?.value;
            if (group) state.set('conference', group);
            for (const key of ['q', 'conference', 'lsort', 'ldir']) {
                const value = state.get(key);
                if (value) q.set(key, value);
                else q.delete(key);
            }
        }
        for (const key of ['q', 'conference', 'hide', ...(changeMetric ? [] : ['lsort', 'ldir'])]) {
            const value = q.get(key);
            if (value !== null) url.searchParams.set(key, value);
            else if (key === 'hide' && root.querySelector('[data-columns-list] input[data-key]')) {
                // The browser picker consumes an empty hide=. Carry its rendered
                // state so opening another season also preserves show-all.
                url.searchParams.set(key, hiddenLeaderColumns(root).join('.'));
            } else url.searchParams.delete(key);
        }
        return url.pathname + url.search;
    };
    for (const select of root.getElementsByTagName('select')) {
        if (!select.hasAttribute('data-leader-view')) continue;
        if (select.dataset.leaderView === 'season') {
            const current = select.selectedOptions[0];
            win.addEventListener('pageshow', event => {
                if (event.persisted && current && !current.selected) current.selected = true;
            });
        }
        select.addEventListener('change', () => {
            const option = select.selectedOptions[0];
            if (option) option.value = carry(option.value, select.dataset.leaderView === 'metric');
        }, true); // before SELECT_NAV
    }
    root.querySelectorAll<HTMLAnchorElement>('a[data-leader-view]').forEach(a => {
        for (const event of ['focus', 'click', 'auxclick', 'contextmenu']) {
            a.addEventListener(event, () => { a.href = carry(a.href, a.dataset.leaderView === 'metric'); });
        }
    });
}

function onColumnChange(root: HTMLElement, update: () => void) {
    const columns = root.querySelector('[data-flag="hide-columns"]');
    columns?.addEventListener('change', update);
    // Checkboxes already fire change. Opening the picker or focusing a
    // label doesn't change any axis and shouldn't force header layout.
    columns?.addEventListener('click', event => {
        if ((event.target as Element).closest('[data-columns-all], [data-columns-none]')) update();
    });
}
