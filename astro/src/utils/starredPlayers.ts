/**
 * The browser half of starred players ('bball-starred-players', ACC-2026-0509): a star on each player row and on the player
 * page, and a "Starred only" filter over the page's player table. The list stays in this browser's localStorage, so the
 * page's HTML is the same for every viewer.
 *
 * 'starred-players-sync' (ACC-2026-0509): a page carrying `data-star-sync` in a browser that has been signed into Plus
 * (`gop:plus`) also keeps the list on the account, through /plus/api/players/<league>.
 */
import { PLUS_HINT_KEY } from './plusHint';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const starsKey = (league: string) => `gop:players:${league}`;
export const MAX_STARS = 200;
/** The leagues with starred players, each its own list. */
export const STAR_LEAGUES = ['nba', 'wnba', 'mbb', 'wbb'] as const;
export type StarLeague = typeof STAR_LEAGUES[number];
export const isStarLeague = (v: unknown): v is StarLeague => (STAR_LEAGUES as readonly unknown[]).includes(v);
export const starsApi = (league: string) => `/plus/api/players/${league}`;
/** When this browser last read the account's list; absent until its first sync. */
export const starsSyncedKey = (league: string) => `gop:players:synced:${league}`;
/** A star this browser changed that the account has not confirmed (offline, a failed save): it wins over the account. */
export const starsPendingKey = (league: string) => `gop:players:pending:${league}`;
const SYNC_EVERY_MS = 5 * 60_000;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Any stored value to a clean list of player ids, the newest MAX_STARS kept. */
export function cleanStars(raw: unknown): string[] {
    const ids = (Array.isArray(raw) ? raw : []).map((v) => String(v ?? '')).filter((v) => /^\d{1,12}$/.test(v));
    return [...new Set(ids)].slice(-MAX_STARS);
}

function readStars(store: Store | null, league: string): Set<string> {
    try { return new Set(cleanStars(JSON.parse(store?.getItem(starsKey(league)) ?? '[]'))); } catch { return new Set(); }
}

function put(store: Store | null, key: string, value: string | null) {
    try { value === null ? store?.removeItem(key) : store?.setItem(key, value); } catch { /* full or blocked: this page only */ }
}

/**
 * Keeps a league's stars on the Plus account. `pull` runs on load, at most every SYNC_EVERY_MS: an unconfirmed change here
 * is sent, else the account's list replaces the browser's. `push` sends the list after each star. A browser's first sync,
 * whichever comes first, joins the two lists, so signing in never drops a star made before. A 401 (signed out, or Plus
 * ended) drops the hint and the list stays in the browser. Any other failure is left for the next load.
 */
export function starSync(league: string, store: Store | null, list: { get(): string[]; set(ids: string[]): void }, fetcher: Fetch, now: () => number = Date.now) {
    let edits = 0;
    const hinted = () => { try { return store?.getItem(PLUS_HINT_KEY) === '1'; } catch { return false; } };
    const read = (key: string) => { try { return store?.getItem(key) ?? null; } catch { return null; } };
    const ask = async (init?: RequestInit): Promise<{ ids: string[]; saved: boolean } | null> => {
        try {
            const res = await fetcher(starsApi(league), { credentials: 'same-origin', ...init });
            if (res.status === 401) put(store, PLUS_HINT_KEY, null);
            if (!res.ok) return null;
            const j = await res.json() as { ids?: unknown; saved?: unknown };
            return { ids: cleanStars(j.ids), saved: j.saved === true };
        } catch { return null; }
    };
    const send = async () => {
        const at = edits;
        const done = await ask({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: list.get() }) });
        // a star changed while this save was out is still unconfirmed: its own save clears the mark
        if (done && at === edits) put(store, starsPendingKey(league), null);
        if (done) put(store, starsSyncedKey(league), String(now()));
    };
    /** This browser's first sync: its list and the account's, joined, on both. */
    const join = async () => {
        const account = await ask();
        if (!account) return;
        const joined = cleanStars([...account.ids, ...list.get()]);
        list.set(joined);
        if (joined.join() !== account.ids.join()) return send();
        put(store, starsPendingKey(league), null);
        put(store, starsSyncedKey(league), String(now()));
    };
    return {
        async push() {
            edits++;
            if (!hinted()) return;
            put(store, starsPendingKey(league), '1');
            // before the first sync, sending the browser's list alone would replace stars it has never seen
            await (read(starsSyncedKey(league)) === null ? join() : send());
        },
        async pull() {
            if (!hinted()) return;
            const last = read(starsSyncedKey(league));
            if (last === null) return join();
            if (read(starsPendingKey(league)) === '1') return send();
            if (Math.abs(now() - Number(last)) < SYNC_EVERY_MS) return;
            const at = edits;
            const account = await ask();
            // changed while the read was out: that change has sent the list itself
            if (!account || at !== edits) return;
            if (!account.saved && list.get().length) return send();
            list.set(account.ids);
            put(store, starsSyncedKey(league), String(now()));
        },
    };
}

export function initStarredPlayers(doc: Document, getStore: () => Store | null, fetcher: Fetch = (input, init) => fetch(input, init)): void {
    const buttons = [...doc.querySelectorAll<HTMLButtonElement>('[data-star]')].filter((b) => !b.dataset.starBound);
    if (!buttons.length) return;
    let store: Store | null = null;
    try { store = getStore(); } catch { /* storage blocked: the stars last as long as the page */ }
    const league = buttons[0].dataset.starLeague!;
    let stars = readStars(store, league);
    let only = false;
    const bar = doc.getElementById('starred-players');
    const toggle = bar?.querySelector<HTMLButtonElement>('[data-stars-only]');
    const note = bar?.querySelector<HTMLElement>('[data-stars-note]');

    const render = () => {
        let shown = 0;
        for (const b of buttons) {
            const on = stars.has(b.dataset.star!);
            b.setAttribute('aria-pressed', String(on));
            const icon = b.querySelector('i');
            icon?.classList.toggle('bi-star-fill', on);
            icon?.classList.toggle('bi-star', !on);
            const text = b.querySelector('[data-star-text]');
            if (text) text.textContent = on ? 'Starred' : 'Star player';
            if (on) shown++;
            // d-none, not `hidden`: the name filter (NbaNameFilter) owns `hidden`, so the two filters add up
            if (bar) b.closest('tr')?.classList.toggle('d-none', only && !on);
        }
        toggle?.setAttribute('aria-pressed', String(only));
        toggle?.classList.toggle('active', only);
        if (note) note.textContent = only && !shown ? (stars.size ? 'None of your starred players are in this table.' : 'Star a player to filter by.') : '';
    };

    const save = (ids: string[]) => { stars = new Set(ids); put(store, starsKey(league), JSON.stringify(ids)); };
    const sync = doc.querySelector('[data-star-sync]')
        ? starSync(league, store, { get: () => (store ? [...readStars(store, league)] : [...stars]), set: (ids) => { save(ids); render(); } }, fetcher) : null;

    for (const b of buttons) {
        b.dataset.starBound = '1';
        b.addEventListener('click', () => {
            const id = b.dataset.star!;
            // read again first: another tab may have starred someone since this page loaded
            if (store) stars = readStars(store, league);
            if (!stars.delete(id)) stars.add(id);
            save(cleanStars([...stars]));
            render();
            void sync?.push();
        });
    }
    toggle?.addEventListener('click', () => { only = !only; render(); });
    render();
    doc.documentElement.dataset.stars = 'on';
    void sync?.pull();
}
