/**
 * 'gop-plus': the browser half of "My teams" (components/schedule/MyTeamsFilter.astro). Runs client-side only:
 * no server import, so the scoreboard's HTML stays the same for every viewer. The list is localStorage first;
 * a browser that opened /plus signed in (`gop:plus`) also syncs with /plus/api/teams.
 */

export const PLUS_HINT_KEY = 'gop:plus';
export const listKey = (league: string) => `gop:myteams:${league}`;
export const viewKey = (league: string) => `gop:myteams:view:${league}`;
const TEAMS_API = '/plus/api/teams';
const MAX = 40;
/** When this browser last read the account's list for a league; reads are at most every SYNC_EVERY_MS. */
export const syncedKey = (league: string) => `gop:myteams:synced:${league}`;
/** A save this browser made that the account has not confirmed yet (a failed PUT, offline): it wins over the account. */
export const pendingKey = (league: string) => `gop:myteams:pending:${league}`;
export const SYNC_EVERY_MS = 5 * 60_000;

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
 * `hidden` plus an inline `display: none !important`: a card's column can carry Bootstrap's `.d-flex` (display:flex
 * !important, the full-names layout), which beats the `hidden` attribute; an inline important declaration beats both.
 */
function hide(el: HTMLElement, off: boolean) {
    el.hidden = off;
    if (off) el.style.setProperty('display', 'none', 'important');
    else el.style.removeProperty('display');
}

/** Show or hide every `[data-team-ids]` element (and the phone list's empty kickoff headers); returns how many show. */
export function applyMyTeams(doc: Document, mine: ReadonlySet<string>, filtering: boolean): number {
    let shown = 0;
    doc.querySelectorAll<HTMLElement>('[data-team-ids]').forEach((el) => {
        const keep = !filtering || (el.dataset.teamIds ?? '').split(',').some((id) => mine.has(id));
        hide(el, !keep);
        if (keep) shown++;
    });
    doc.querySelectorAll<HTMLElement>('.gb-slot').forEach((h) => {
        let any = false;
        for (let n = h.nextElementSibling; n && !n.classList.contains('gb-slot'); n = n.nextElementSibling) {
            if (n.hasAttribute('data-team-ids') && !(n as HTMLElement).hidden) { any = true; break; }
        }
        hide(h, filtering && !any);
    });
    return shown;
}

/** `id:abbr,id:abbr` (each part URI-encoded), the bar's `data-teams`, to [id, abbr] pairs; malformed parts are dropped. */
export function parseTeamList(raw: string | undefined): [string, string][] {
    const out: [string, string][] = [];
    for (const part of (raw ?? '').split(',')) {
        const i = part.indexOf(':');
        if (i < 1) continue;
        try {
            const id = decodeURIComponent(part.slice(0, i)), abbr = decodeURIComponent(part.slice(i + 1));
            if (/^\d{1,8}$/.test(id)) out.push([id, abbr]);
        } catch { /* a malformed escape: skip that team */ }
    }
    return out;
}

/**
 * The dialog's checkboxes, built the first time it opens from the bar's `data-teams`, so the scoreboard's HTML and
 * DOM carry one attribute instead of a label per team. Text goes in through textContent, never markup.
 */
export function buildTeamGrid(doc: Document, root: HTMLElement, sheet: HTMLElement): void {
    const grid = sheet.querySelector<HTMLElement>('[data-my-teams-grid]');
    if (!grid || grid.childElementCount) return;
    const logoLeague = root.dataset.logoLeague ?? 'ncaa';
    for (const [id, abbr] of parseTeamList(root.dataset.teams)) {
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
        img.src = `https://a.espncdn.com/i/teamlogos/${logoLeague}/500/${id}.png`;
        const name = doc.createElement('span');
        name.textContent = abbr;
        // `as any`: the Workers types' Element.append (HTMLRewriter's) shadows the DOM one under astro check
        (label as any).append(box, img, name);
        (grid as any).append(label);
    }
}

/** The API's `{teams, set}`; an unexpected body reads as an account with nothing saved. */
async function stateOf(res: Response): Promise<{ teams: Record<string, unknown>; set: string[] }> {
    const body: unknown = await res.json().catch(() => null);
    const b = (body && typeof body === 'object' ? body : {}) as { teams?: unknown; set?: unknown };
    const teams = b.teams && typeof b.teams === 'object' ? b.teams as Record<string, unknown> : {};
    const set = Array.isArray(b.set) ? b.set.map(String) : [];
    return { teams, set };
}

export function initMyTeams(doc: Document, getStore: () => Store | null, fetchFn: Fetch): void {
    const root = doc.getElementById('my-teams');
    const sheet = doc.getElementById('my-teams-sheet') as HTMLDialogElement | null;
    const league = root?.dataset.league;
    if (!root || !league) return;
    const store = safeStore(getStore);
    let mine = new Set(readList(store, league));
    let view: 'all' | 'mine' = (() => { try { return store?.getItem(viewKey(league)) === 'mine' ? 'mine' : 'all'; } catch { return 'all'; } })();
    /** the account's state as last read: its lists and the leagues ever saved */
    let remote: { teams: Record<string, unknown>; set: string[] } | null = null;
    const note = root.querySelector<HTMLElement>('[data-my-teams-note]');

    const render = () => {
        const filtering = view === 'mine' && mine.size > 0;
        const shown = applyMyTeams(doc, mine, filtering);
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
        remote = await stateOf(res);
        write(store, syncedKey(league), String(Date.now()));
        return true;
    };

    let edits = 0;  // saves made on this page; a read that started before one is stale
    const pending = () => { try { return store?.getItem(pendingKey(league)) === '1'; } catch { return false; } };

    const push = async () => {
        if (!hinted()) return;
        try {
            // only this league is sent: the server keeps the other league's list, whatever this page last saw of it
            const res = await fetchFn(TEAMS_API, {
                method: 'PUT', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [league]: [...mine] }),
            });
            if (res.status === 401) { remote = null; write(store, PLUS_HINT_KEY, null); return; }
            if (res.ok) { remote = await stateOf(res); write(store, pendingKey(league), null); }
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
            if (!(await fetchRemote()) || !remote) return;
            if (pending() || edits !== before) {
                // this browser saved since the account last confirmed (a failed or in-flight PUT): its list wins
                await push();
            } else if (remote.set.includes(league)) {
                // the account's list wins once this league was ever saved, an empty one included, so a removal or a
                // clear on another device sticks
                mine = new Set(cleanIds(remote.teams[league]));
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
    if (sheet && typeof sheet.showModal === 'function') {
        edit?.addEventListener('click', () => {
            buildTeamGrid(doc, root, sheet);
            sheet.querySelectorAll<HTMLInputElement>('[data-my-team]').forEach((c) => { c.checked = mine.has(c.value); });
            // a dismissal (Escape) keeps the last returnValue, so a reopen after a Save would save again on Escape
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
        edit?.remove();  // no <dialog>: no button that does nothing
    }

    root.style.visibility = '';
    render();
    void sync();
}
