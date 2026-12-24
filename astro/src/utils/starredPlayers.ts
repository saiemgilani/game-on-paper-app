/**
 * The browser half of starred players ('bball-starred-players', ACC-2026-0509): a star on each player row and on the player
 * page, and a "Starred only" filter over the page's player table. The list stays in this browser's localStorage, so the
 * page's HTML is the same for every viewer.
 */
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const starsKey = (league: string) => `gop:players:${league}`;
export const MAX_STARS = 200;

/** Any stored value to a clean list of player ids, the newest MAX_STARS kept. */
export function cleanStars(raw: unknown): string[] {
    const ids = (Array.isArray(raw) ? raw : []).map((v) => String(v ?? '')).filter((v) => /^\d{1,12}$/.test(v));
    return [...new Set(ids)].slice(-MAX_STARS);
}

function readStars(store: Store | null, league: string): Set<string> {
    try { return new Set(cleanStars(JSON.parse(store?.getItem(starsKey(league)) ?? '[]'))); } catch { return new Set(); }
}

export function initStarredPlayers(doc: Document, getStore: () => Store | null): void {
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

    for (const b of buttons) {
        b.dataset.starBound = '1';
        b.addEventListener('click', () => {
            const id = b.dataset.star!;
            // read again first: another tab may have starred someone since this page loaded
            if (store) stars = readStars(store, league);
            if (!stars.delete(id)) stars.add(id);
            stars = new Set(cleanStars([...stars]));
            try { store?.setItem(starsKey(league), JSON.stringify([...stars])); } catch { /* full or blocked: this page only */ }
            render();
        });
    }
    toggle?.addEventListener('click', () => { only = !only; render(); });
    render();
    doc.documentElement.dataset.stars = 'on';
}
