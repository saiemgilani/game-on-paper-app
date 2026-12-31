/**
 * 'gop-plus': the browser half of "My teams" (components/schedule/MyTeamsFilter.astro). Runs client-side only:
 * no server import, so the scoreboard's HTML stays the same for every viewer. The list is localStorage first;
 * a browser that opened /plus signed in (`gop:plus`) also syncs with /plus/api/teams.
 *
 * The server renders only the bar. Which teams play in which game is read from the page: every card and phone row
 * already carries each team's logo with a `team-logo-<id>` class (the dark-mode logo swap keys on it), so the
 * scoreboard adds nothing per game or per team. The dialog and its styles are built here, and its team list (logo
 * and abbreviation, as the cards show them) the first time it opens.
 */

import { PLUS_HINT_KEY } from './plusHint';

export { PLUS_HINT_KEY };
export const listKey = (league: string) => `gop:myteams:${league}`;
export const viewKey = (league: string) => `gop:myteams:view:${league}`;
const TEAMS_API = '/plus/api/teams';
const MAX = 40;
/** When this browser last read the account's list for a league; reads are at most every SYNC_EVERY_MS. */
export const syncedKey = (league: string) => `gop:myteams:synced:${league}`;
/** A save this browser made that the account has not confirmed yet (a failed PUT, offline): it wins over the account. */
export const pendingKey = (league: string) => `gop:myteams:pending:${league}`;
const SYNC_EVERY_MS = 5 * 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Any stored value to a clean list of ESPN team ids (the server's parseSavedTeams rule). */
export function cleanIds(raw: unknown): string[] {
    const ids = (Array.isArray(raw) ? raw : []).map((v) => String(v ?? '').trim()).filter((v) => /^\d{1,8}$/.test(v));
    return [...new Set(ids)].slice(0, MAX);
}

function safeStore(get: () => Store | null): Store | null {
    try { return get(); } catch { return null; }
}

function readList(store: Store | null, league: string): string[] {
    try { return cleanIds(JSON.parse(store?.getItem(listKey(league)) ?? '[]')); } catch { return []; }
}

function write(store: Store | null, key: string, value: string | null) {
    try { value === null ? store?.removeItem(key) : store?.setItem(key, value); } catch { /* storage off: this page only */ }
}

/**
 * A game on the page: a desktop card's grid column (GameThumb, `.col-xl-3`) or a phone row (GameCompactRow,
 * `a.game-banner`). Both hold one logo per team, `img.team-logo-<id>` (TeamRow / GameCompactRow).
 */
// leans on GameThumb's `.col-xl-3` grid class; test/myTeams.render.test.ts pins it against the real scoreboard render
const GAME = '.game-banner, .col-xl-3';
const LOGO = 'img[class*="team-logo-"]';
const logoId = (img: Element) => /(?:^|\s)team-logo-(\S+)/.exec(img.getAttribute('class') ?? '')?.[1] ?? '';

/** Every game on the page (in `scope`) with the ids of its teams, read from their logos. */
export function gamesOnPage(scope: ParentNode): Map<HTMLElement, string[]> {
    const games = new Map<HTMLElement, string[]>();
    scope.querySelectorAll<HTMLImageElement>(LOGO).forEach((img) => {
        const game = img.closest<HTMLElement>(GAME);
        if (!game) return;
        const ids = games.get(game) ?? [];
        ids.push(logoId(img));
        games.set(game, ids);
    });
    return games;
}

/**
 * The abbreviation beside a logo as the page shows it on a phone: a phone row's `.gb-abbr`, or a card's name
 * (`.h4`; with full names, its `.d-md-none` abbreviation). The rank, the possession dot and its screen-reader text,
 * and the md+ location are not part of it.
 */
function abbrBeside(img: Element): string {
    const name = img.closest('.gb-side')?.querySelector('.gb-abbr') ?? img.nextElementSibling?.querySelector('.h4');
    if (!name) return '';
    const copy = name.cloneNode(true) as Element;
    // `.ms-1` is generic (any spacer inside the name goes too); inside a card's `.h4` it is only TeamRow's possession dot
    copy.querySelectorAll('.gb-rank, .gb-ball, .d-md-inline, .ms-1').forEach((n) => n.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export interface PageTeam { id: string; abbr: string; logo: string }

/**
 * One entry per real team on the page, sorted by abbreviation: the dialog's list. A TBD placeholder (id 0, or an
 * abbreviation of TBD) is left out, as the server's check for the bar leaves it out. The logo is the page's own
 * `src`, already in the browser's cache, and keeps its `team-logo-<id>` class for the dark-mode swap.
 */
export function teamsOnPage(scope: ParentNode): PageTeam[] {
    const teams = new Map<string, PageTeam>();
    scope.querySelectorAll<HTMLImageElement>(LOGO).forEach((img) => {
        const id = logoId(img);
        if (teams.has(id) || !/^\d{1,8}$/.test(id) || id === '0' || !img.closest(GAME)) return;
        const abbr = abbrBeside(img);
        if (!abbr || abbr === 'TBD') return;
        teams.set(id, { id, abbr, logo: img.getAttribute('src') ?? '' });
    });
    return [...teams.values()].sort((a, b) => a.abbr.localeCompare(b.abbr));
}

/**
 * `hidden` plus an inline `display: none !important`: a card's column can carry Bootstrap's `.d-flex` (display:flex
 * !important, the full-names layout), which beats the `hidden` attribute; an inline important declaration beats both.
 */
export function hide(el: HTMLElement, off: boolean) {
    el.hidden = off;
    if (off) el.style.setProperty('display', 'none', 'important');
    else el.style.removeProperty('display');
}

/** The phone scoreboard's "Finished" line ('easy-read') shows only over a game that shows. */
export function showFinishedLine(doc: Document, games: ReadonlyMap<HTMLElement, unknown>) {
    const line = doc.getElementById('finished-games');
    if (!line) return;
    let n = line.nextElementSibling as HTMLElement | null;
    while (n && !(games.has(n) && !n.hidden)) n = n.nextElementSibling as HTMLElement | null;
    hide(line, !n);
}

/** Show or hide every game (and the phone list's empty kickoff headers and empty status sections); returns how many show. */
export function applyMyTeams(doc: Document, mine: ReadonlySet<string>, filtering: boolean, games = gamesOnPage(doc)): number {
    let shown = 0;
    games.forEach((ids, el) => {
        const keep = !filtering || ids.some((id) => mine.has(id));
        hide(el, !keep);
        if (keep) shown++;
    });
    doc.querySelectorAll<HTMLElement>('.gb-slot').forEach((h) => {
        let any = false;
        for (let n = h.nextElementSibling; n && !n.classList.contains('gb-slot'); n = n.nextElementSibling) {
            if (games.has(n as HTMLElement) && !(n as HTMLElement).hidden) { any = true; break; }
        }
        hide(h, filtering && !any);
    });
    showFinishedLine(doc, games);
    // the basketball scoreboard's status sections (Live / Final / Upcoming): one with no game left showing goes too, with
    // its link in the jump bar, and the bar itself once every link in it is hidden (no empty landmark)
    const sectionIds = new Set<string>();
    doc.querySelectorAll<HTMLElement>('section').forEach((s) => {
        const inside = [...games.keys()].filter((g) => s.contains(g));
        if (!inside.length) return;
        const off = filtering && inside.every((g) => g.hidden);
        hide(s, off);
        if (!s.id) return;
        sectionIds.add(s.id);
        doc.querySelectorAll<HTMLElement>(`a[href="#${s.id}"]`).forEach((a) => hide(a, off));
    });
    doc.querySelectorAll<HTMLElement>('nav').forEach((n) => {
        const links = [...n.querySelectorAll<HTMLElement>('a')];
        if (links.length && links.every((a) => sectionIds.has(a.getAttribute('href')?.slice(1) ?? ''))) hide(n, links.every((a) => a.hidden));
    });
    return shown;
}

/** The dialog's styles, injected once with it rather than shipped in every scoreboard's HTML. */
const SHEET_CSS = `#my-teams-sheet { border: 0; background: transparent; color: inherit; width: min(36rem, 100% - 2rem); max-height: calc(100% - 2rem); }
#my-teams-sheet .modal-content { overflow-y: auto; max-height: calc(100dvh - 2rem); }
#my-teams-sheet .my-teams-grid { display: grid; max-height: 40dvh; overflow-y: auto; padding: .25rem; grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr)); gap: .5rem; }
@media (max-width: 575.98px) {
    #my-teams-sheet .btn, #my-teams-sheet .my-teams-grid label { min-height: 44px; }
    #my-teams-sheet .btn-close { min-width: 44px; min-height: 44px; }
}`;

/** An element from fixed attributes and children; text goes in as text nodes, never parsed as markup. */
function el(doc: Document, tag: string, attrs: Record<string, string>, ...children: (Node | string)[]): HTMLElement {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    // `as any`: the Workers types' Element.append (HTMLRewriter's) shadows the DOM one under astro check
    (e as any).append(...children);
    return e;
}

/** The sheet's fixed contents: the team list goes in later (buildTeamGrid). */
function sheetForm(doc: Document): HTMLElement {
    const submit = (cls: string, value: string, text: string, attrs: Record<string, string> = {}) =>
        el(doc, 'button', { type: 'submit', class: cls, value, ...attrs }, text);
    return el(doc, 'form', { class: 'modal-content', method: 'dialog' },
        el(doc, 'div', { class: 'modal-header' },
            el(doc, 'h2', { class: 'modal-title fs-5', id: 'my-teams-title' }, 'My teams'),
            submit('btn-close', 'cancel', '', { 'aria-label': 'Close' })),
        el(doc, 'div', { class: 'modal-body' },
            el(doc, 'p', { class: 'text-small text-muted' }, 'Star the teams to follow. Teams not playing on this page stay starred.'),
            el(doc, 'input', { type: 'search', class: 'form-control', 'aria-label': 'Find a team by abbreviation', placeholder: 'Find a team by abbreviation', style: 'min-height: 44px' }),
            el(doc, 'p', { class: 'small text-muted my-1', role: 'status' }),
            el(doc, 'div', { class: 'my-teams-grid', 'data-my-teams-grid': '' })),
        el(doc, 'div', { class: 'modal-footer' },
            submit('btn btn-sm btn-outline-secondary', 'cancel', 'Cancel'),
            submit('btn btn-sm btn-outline-primary', 'save', 'Save')));
}

/**
 * The team-picker <dialog>, built after the bar with its styles (once; an existing one is reused). Null in a
 * browser without <dialog> support, and then nothing (sheet or style) is added to the page.
 */
export function mountSheet(doc: Document, root: HTMLElement): HTMLDialogElement | null {
    const existing = doc.getElementById('my-teams-sheet') as HTMLDialogElement | null;
    if (existing) return existing;
    const sheet = doc.createElement('dialog');
    if (typeof sheet.showModal !== 'function') return null;
    sheet.id = 'my-teams-sheet';
    sheet.className = 'p-0';
    sheet.setAttribute('aria-labelledby', 'my-teams-title');
    (sheet as any).append(sheetForm(doc));
    const style = doc.createElement('style');
    style.textContent = SHEET_CSS;
    doc.head.appendChild(style);
    root.insertAdjacentElement('afterend', sheet);
    return sheet;
}

/** The dialog's checkboxes, built the first time it opens from the teams on the page. Text goes in through textContent. */
function buildTeamGrid(doc: Document, sheet: HTMLElement, teams: readonly PageTeam[]): void {
    const grid = sheet.querySelector<HTMLElement>('[data-my-teams-grid]');
    if (!grid || grid.childElementCount) return;
    for (const { id, abbr, logo } of teams) {
        const label = doc.createElement('label');
        label.className = 'd-flex align-items-center gap-2';
        const box = doc.createElement('input');
        box.className = 'form-check-input mt-0';
        box.type = 'checkbox';
        box.value = id;
        box.setAttribute('data-my-team', '');
        const img = doc.createElement('img');
        img.className = `team-logo-${id}`;
        img.width = 20;
        img.height = 20;
        img.alt = '';
        img.loading = 'lazy';
        img.src = logo;
        const name = doc.createElement('span');
        name.textContent = abbr;
        // `as any`: the Workers types' Element.append (HTMLRewriter's) shadows the DOM one under astro check
        (label as any).append(box, img, name);
        (grid as any).append(label);
    }
}

// Filter the choices in place. Hidden checkboxes still participate in Save.
function teamSearch(sheet: HTMLDialogElement) {
    const search = sheet.querySelector<HTMLInputElement>('input[type="search"]')!;
    const status = sheet.querySelector<HTMLElement>('[role="status"]')!;
    const grid = sheet.querySelector<HTMLElement>('[data-my-teams-grid]')!;
    const filter = () => {
        const term = search.value.trim().toLowerCase();
        let count = 0;
        for (const label of grid.querySelectorAll('label')) {
            const match = !term || label.textContent.toLowerCase().includes(term);
            if (label.hidden === match) hide(label, !match);
            if (match) count++;
        }
        grid.scrollTop = 0;
        status.textContent = count ? count + ' of ' + grid.childElementCount + ' teams' : 'No matching teams on this page.';
    };
    const reset = () => { search.value = ''; filter(); };
    search.addEventListener('input', filter);
    sheet.addEventListener('keydown', event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const typing = event.target === search;
        if (!typing && !grid.contains(event.target as Node)) return;
        if (event.key === 'Escape' && search.value) {
            event.preventDefault();
            reset();
            search.focus();
            return;
        }
        const submit = typing && event.key === 'Enter';
        if (!submit && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        // The form's first submit button is Close. Never submit on a search.
        event.preventDefault();
        const boxes = [...grid.querySelectorAll<HTMLInputElement>('label:not([hidden]) input')];
        const index = boxes.indexOf(event.target as HTMLInputElement);
        const next = event.key === 'ArrowUp' ? (typing ? boxes.at(-1) : boxes[index - 1] ?? search) : boxes[index + 1];
        next?.focus();
    });
    return reset;
}

// An invalid response is neither an empty account nor permission to seed one.
async function stateOf(res: Response, league: string): Promise<{ teams: Record<string, unknown>; set: string[] }> {
    const body = await res.json() as { ok?: unknown; teams?: Record<string, unknown>; set?: unknown };
    if (body?.ok !== true || !body.teams || typeof body.teams !== 'object' || Array.isArray(body.teams)
        || !Array.isArray(body.set) || !body.set.every(value => typeof value === 'string')) {
        throw new Error('Invalid saved teams response');
    }
    const list = body.teams[league];
    if (!Array.isArray(list) || list.length !== cleanIds(list).length ||
        list.some(id => typeof id !== 'string' || !/^\d{1,8}$/.test(id)) ||
        (list.length && !body.set.includes(league))) {
        throw new Error('Incomplete saved teams list');
    }
    return { teams: body.teams, set: body.set };
}

export function initMyTeams(doc: Document, getStore: () => Store | null, fetchFn: Fetch): void {
    const root = doc.getElementById('my-teams');
    const league = root?.dataset.league;
    // once per bar: a second call (the script evaluated twice) must not add listeners, so a save is one write and one PUT
    if (!root || !league || root.dataset.myTeamsInit) return;
    root.dataset.myTeamsInit = '1';
    // the page does not change under the script (a live scoreboard reloads itself), so its games are read once
    const games = gamesOnPage(doc);
    let teams: PageTeam[] | null = null;
    const store = safeStore(getStore);
    let mine = new Set(readList(store, league));
    let view: 'all' | 'mine' = (() => { try { return store?.getItem(viewKey(league)) === 'mine' ? 'mine' : 'all'; } catch { return 'all'; } })();
    /** the account's state as last read: its lists and the leagues ever saved */
    let remote: { teams: Record<string, unknown>; set: string[] } | null = null;
    const note = root.querySelector<HTMLElement>('[data-my-teams-note]');

    const render = () => {
        const filtering = view === 'mine' && mine.size > 0;
        const shown = applyMyTeams(doc, mine, filtering, games);
        root.querySelectorAll<HTMLButtonElement>('[data-my-teams-view]').forEach((b) => {
            const on = b.dataset.myTeamsView === view;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', String(on));
        });
        if (note) {
            note.textContent = view === 'mine' && mine.size === 0 ? 'Choose teams to filter by.'
                : filtering && shown === 0 ? 'None of your teams play here.' : '';
        }
    };

    const hinted = () => { try { return store?.getItem(PLUS_HINT_KEY) === '1'; } catch { return false; } };
    /** GET the account's lists into `remote`; false when signed out (the hint goes) or unreachable. */
    const fetchRemote = async (): Promise<boolean> => {
        const res = await fetchFn(TEAMS_API, { credentials: 'same-origin' });
        if (res.status === 401) { remote = null; write(store, PLUS_HINT_KEY, null); return false; }
        if (!res.ok) return false;
        remote = await stateOf(res, league);
        write(store, syncedKey(league), String(Date.now()));
        return true;
    };

    let edits = 0;  // saves made on this page; a read that started before one is stale
    const pending = () => { try { return store?.getItem(pendingKey(league)) === '1'; } catch { return false; } };

    const push = async () => {
        if (!hinted()) return;
        const revision = edits;
        try {
            // only this league is sent: the server keeps the other league's list, whatever this page last saw of it
            const res = await fetchFn(TEAMS_API, {
                method: 'PUT', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [league]: [...mine] }),
            });
            if (res.status === 401) { remote = null; write(store, PLUS_HINT_KEY, null); return; }
            // the save is confirmed only when the account now lists this league (the server drops a league that is not
            // live for this request, ACC-2026-0360)
            if (!res.ok) return;
            const confirmed = await stateOf(res, league);
            if (edits !== revision || !confirmed.set.includes(league)) return;
            const ids = cleanIds(confirmed.teams[league]);
            if (ids.length !== mine.size || !ids.every(id => mine.has(id))) return;
            // Another tab can save while the response is in flight.
            if (store?.getItem(listKey(league)) === JSON.stringify([...mine])) write(store, pendingKey(league), null);
        } catch { /* offline: the local list stands, still pending, and the next load pushes it */ }
    };

    const sync = async () => {
        if (!hinted()) return;
        // the scoreboard reloads itself every minute during live games: read the account at most every few minutes
        let last = 0;
        try { last = Number(store?.getItem(syncedKey(league)) ?? 0); } catch { /* no storage: no hint either */ }
        if (Date.now() - last < SYNC_EVERY_MS) return;
        try {
            const before = edits;
            const prior = store?.getItem(listKey(league));
            if (!(await fetchRemote()) || !remote) return;
            if (before === edits && prior !== store?.getItem(listKey(league))) return;
            if (pending() || edits !== before) {
                // this browser saved since the account last confirmed (a failed or in-flight PUT): its list wins
                await push();
            } else if (remote.set.includes(league)) {
                // the account's list wins once this league was ever saved, an empty one included, so a removal or a
                // clear on another device sticks
                const previous = mine;
                mine = new Set(cleanIds(remote.teams[league]));
                // Refresh untouched boxes in an open sheet without undoing a local edit.
                sheet?.querySelectorAll<HTMLInputElement>('[data-my-team]').forEach(box => {
                    if (box.checked === previous.has(box.value)) box.checked = mine.has(box.value);
                });
                write(store, listKey(league), JSON.stringify([...mine]));
                render();
            } else if (mine.size) {
                await push();  // first sync from this browser: the account starts from the local list
            }
        } catch { /* offline: the local list stands */ }
    };

    root.querySelectorAll<HTMLButtonElement>('[data-my-teams-view]').forEach((b) => b.addEventListener('click', () => {
        view = b.dataset.myTeamsView === 'mine' ? 'mine' : 'all';
        write(store, viewKey(league), view);
        render();
    }));

    const edit = root.querySelector<HTMLButtonElement>('[data-my-teams-edit]');
    const sheet = mountSheet(doc, root);
    if (sheet) {
        const resetSearch = teamSearch(sheet);
        edit?.setAttribute('aria-controls', sheet.id);
        edit?.addEventListener('click', () => {
            buildTeamGrid(doc, sheet, teams ??= teamsOnPage(doc));
            sheet.querySelectorAll<HTMLInputElement>('[data-my-team]').forEach((c) => { c.checked = mine.has(c.value); });
            // a dismissal (Escape) keeps the last returnValue, so a reopen after a Save would save again on Escape
            resetSearch();
            sheet.returnValue = '';
            sheet.showModal();
        });
        sheet.addEventListener('close', () => {
            if (sheet.returnValue !== 'save') return;
            const boxes = [...sheet.querySelectorAll<HTMLInputElement>('[data-my-team]')];
            const onPage = new Set(boxes.map((c) => c.value));
            // teams not on this page keep their star; the page's teams take the checkboxes
            mine = new Set(cleanIds([...[...mine].filter((id) => !onPage.has(id)), ...boxes.filter((c) => c.checked).map((c) => c.value)]));
            write(store, listKey(league), JSON.stringify([...mine]));
            edits++;
            if (hinted()) write(store, pendingKey(league), '1');
            if (mine.size && view === 'all') { view = 'mine'; write(store, viewKey(league), view); }
            render();
            void push();
        });
    } else {
        edit?.remove();  // no <dialog> support (mountSheet added no sheet and no style): no button that does nothing
    }

    root.style.visibility = '';
    render();
    void sync();
}
