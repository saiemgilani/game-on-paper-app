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
/** The stars this browser changed that the account has not confirmed (offline, a failed save), as {id: starred}. */
export const starsPendingKey = (league: string) => `gop:players:pending:${league}`;
const SYNC_EVERY_MS = 5 * 60_000;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Any stored value to a clean list of player ids, the newest MAX_STARS kept. */
export function cleanStars(raw: unknown): string[] {
    const ids = (Array.isArray(raw) ? raw : []).map((v) => String(v ?? '')).filter((v) => /^\d{1,12}$/.test(v));
    return [...new Set(ids)].slice(-MAX_STARS);
}

/** One browser's changes over the stored list: the account keeps a list, a browser sends only what it changed. */
export interface StarChange { add: string[]; drop: string[] }
export function changeStars(ids: string[], { add, drop }: StarChange): string[] {
    const gone = new Set(drop);
    return cleanStars([...ids.filter((id) => !gone.has(id)), ...add]);
}

function readStars(store: Store | null, league: string): Set<string> {
    try { return new Set(cleanStars(JSON.parse(store?.getItem(starsKey(league)) ?? '[]'))); } catch { return new Set(); }
}

function put(store: Store | null, key: string, value: string | null) {
    try { value === null ? store?.removeItem(key) : store?.setItem(key, value); } catch { /* full or blocked: this page only */ }
}

/**
 * Keeps a league's stars on the Plus account. Each star is sent as a change (`push`), never as this browser's whole list:
 * a page left open since the morning can't take off what another device starred since. `pull` runs on load, at most every
 * SYNC_EVERY_MS: unconfirmed changes are sent, else the account's list replaces the browser's. A browser's first sync,
 * whichever comes first, adds its whole list, so signing in never drops a star made before. A 401 (signed out, or Plus
 * ended) drops the hint and the list stays in the browser. Any other failure is left for the next load.
 */
export function starSync(league: string, store: Store | null, list: { get(): string[]; set(ids: string[]): void }, fetcher: Fetch, now: () => number = Date.now) {
    const read = (key: string) => { try { return store?.getItem(key) ?? null; } catch { return null; } };
    const hinted = () => read(PLUS_HINT_KEY) === '1';
    const first = () => read(starsSyncedKey(league)) === null;
    const pending = (): Record<string, boolean> => {
        try {
            const v = JSON.parse(read(starsPendingKey(league)) ?? '{}');
            return v && typeof v === 'object' ? v : {};
        } catch { return {}; }
    };
    const keepPending = (p: Record<string, boolean>) => put(store, starsPendingKey(league), Object.keys(p).length ? JSON.stringify(p) : null);
    const change = (p: Record<string, boolean>): StarChange => ({ add: Object.keys(p).filter((id) => p[id]), drop: Object.keys(p).filter((id) => !p[id]) });
    const ask = async (init?: RequestInit): Promise<{ ids: string[]; saved: boolean } | null> => {
        try {
            const res = await fetcher(starsApi(league), { credentials: 'same-origin', ...init });
            if (res.status === 401) put(store, PLUS_HINT_KEY, null);
            if (!res.ok) return null;
            const j = await res.json() as { ids?: unknown; saved?: unknown };
            return { ids: cleanStars(j.ids), saved: j.saved === true };
        } catch { return null; }
    };
    /** The account's answer, with whatever changed here since it was asked laid over it. */
    const take = (ids: string[]) => {
        list.set(changeStars(ids, change(pending())));
        put(store, starsSyncedKey(league), String(now()));
    };
    const send = async (whole: boolean) => {
        const sent = pending(), { add, drop } = change(sent);
        const done = await ask({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add: whole ? [...new Set([...list.get(), ...add])] : add, drop }) });
        if (!done) return;
        // a star changed again while this save was out is still unconfirmed
        keepPending(Object.fromEntries(Object.entries(pending()).filter(([id, on]) => sent[id] !== on)));
        take(done.ids);
    };
    const refresh = async () => {
        const account = await ask();
        if (!account) return;
        if (!account.saved && list.get().length) return send(true);
        take(account.ids);
    };
    // one request at a time: two saves crossing at the account could each miss the other's star
    let last: Promise<void> = Promise.resolve();
    const queue = (job: () => Promise<void>) => (last = last.then(job));
    return {
        push(id: string, on: boolean): Promise<void> {
            if (!hinted()) return last;
            keepPending({ ...pending(), [id]: on });
            // a save that was waiting may have carried this change already
            return queue(async () => { if (first() || Object.keys(pending()).length) await send(first()); });
        },
        pull(): Promise<void> {
            return queue(async () => {
                if (!hinted()) return;
                if (Object.keys(pending()).length || (first() && list.get().length)) return send(first());
                if (first() || Math.abs(now() - Number(read(starsSyncedKey(league)))) >= SYNC_EVERY_MS) return refresh();
            });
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
            const on = !stars.delete(id);
            if (on) stars.add(id);
            save(cleanStars([...stars]));
            render();
            void sync?.push(id, on);
        });
    }
    toggle?.addEventListener('click', () => { only = !only; render(); });
    render();
    doc.documentElement.dataset.stars = 'on';
    void sync?.pull();
}
