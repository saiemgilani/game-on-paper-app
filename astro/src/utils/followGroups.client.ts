/**
 * 'cfb-follow-conferences' (ACC-2026-0509): the browser half. The list is localStorage only, so a page's HTML is the same for every viewer.
 *
 * Followed games move to the top of the scoreboard under a "Following" line, on the card grid and on the phone list alike; the phone list
 * keeps each game's kickoff line. Followed conferences come first on /standings and followed rivalries on /rivalries. Nothing is hidden, and
 * unfollowing puts the page back in its own order. A game's teams are read from its logos, as My teams does (utils/myTeams.ts gamesOnPage).
 */
import { gamesOnPage, hide, showFinishedLine } from './myTeams';

export const FOLLOW_KEY = 'gop:follow:cfb';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
/** conference ids and rivalry keys ("52-2633", the lower team id first) */
export interface Follows { c: Set<string>; r: Set<string> }

const MAX = 200;
const list = (raw: unknown, shape: RegExp) => new Set((Array.isArray(raw) ? raw : []).map(String).filter((v) => shape.test(v)).slice(0, MAX));

export function readFollows(store: Store | null): Follows {
    let raw: { c?: unknown; r?: unknown } | null = null;
    try { raw = JSON.parse(store?.getItem(FOLLOW_KEY) ?? 'null'); } catch { /* storage off or not ours: nothing followed */ }
    return { c: list(raw?.c, /^\d{1,6}$/), r: list(raw?.r, /^\d{1,8}-\d{1,8}$/) };
}

const pair = (ids: readonly string[]) => [...ids].map(Number).sort((a, b) => a - b).join('-');

/** The elements in the page's order, the followed ones first. */
function followedFirst(els: HTMLElement[], followed: (el: HTMLElement) => boolean): HTMLElement | undefined {
    const [first] = els;
    if (!first?.parentElement) return;
    const parent = first.parentElement;
    const mark = parent.ownerDocument.createComment('');
    parent.insertBefore(mark, first);
    const order = [...els.filter(followed), ...els.filter((el) => !followed(el))];
    for (const el of order) parent.insertBefore(el, mark);
    mark.remove();
    return order[0];
}

function prioritizeLogos(section: HTMLElement, loading: 'eager' | 'lazy'): void {
    const table = section.querySelector<HTMLTableElement>('table[data-lead-logos]');
    if (!table) return;
    const logos = [...table.querySelectorAll('tbody picture img')].slice(0, Number(table.dataset.leadLogos));
    for (const logo of logos) logo.setAttribute('loading', loading);
}

const SLOT = 'gb-slot';

/** The scoreboard's two game lists (the card grid and the phone list); each call arranges them again from the order the server gave. */
function gameLists(doc: Document, games: ReadonlyMap<HTMLElement, string[]>) {
    const lists = new Map<HTMLElement, HTMLElement[]>();
    for (const { parentElement: parent } of games.keys()) if (parent && !lists.has(parent)) lists.set(parent, [...parent.children] as HTMLElement[]);
    const heading = (text: string, phone: boolean) => {
        const h = doc.createElement(phone ? 'h6' : 'h2');
        // SLOT is the class My teams looks for: it hides a line whose games are all filtered out
        h.className = phone ? `${SLOT} small text-muted mt-3 mb-1 ms-1` : `${SLOT} col-12 h6 text-muted mt-2`;
        h.textContent = text;
        h.dataset.followHeading = '';
        return h;
    };
    return (followed: (ids: readonly string[]) => boolean) => lists.forEach((order, parent) => {
        const phone = parent.classList.contains('game-compact-list');
        // a kickoff line and the games under it; the card grid and a sorted phone list have no lines, so they are one block
        const blocks: { line: HTMLElement | null; games: HTMLElement[]; over?: boolean }[] = [{ line: null, games: [] }];
        const other: HTMLElement[] = [];
        // the phone list's "Finished" line stands over the first finished block that is left below the followed games
        let finished: HTMLElement | null = null;
        for (const el of order) {
            if (el.id === 'finished-games') finished = el;
            else if (el.classList.contains(SLOT)) blocks.push({ line: el, games: [], over: !!finished });
            else if (games.has(el)) blocks.at(-1)!.games.push(el);
            else other.push(el);
        }
        const first: HTMLElement[] = [], rest: HTMLElement[] = [];
        for (const { line, games: all, over } of blocks) {
            const mine = all.filter((el) => followed(games.get(el)!)), left = all.filter((el) => !mine.includes(el));
            if (mine.length) first.push(heading(line ? `Following: ${line.textContent!.trim()}` : 'Following', phone), ...mine);
            if (left.length && over && finished && !rest.includes(finished)) rest.push(finished);
            if (left.length) rest.push(...(line ? [line] : mine.length ? [heading('Other games', phone)] : []), ...left);
        }
        parent.querySelectorAll('[data-follow-heading]').forEach((h) => h.remove());
        blocks.forEach(({ line }) => line?.remove());
        finished?.remove();
        for (const el of first.length ? [...first, ...rest, ...other] : order) parent.appendChild(el);
        // under the My teams filter, a line shows only over a game that shows
        parent.querySelectorAll<HTMLElement>(`:scope > .${SLOT}`).forEach((h) => {
            let any = false;
            for (let n = h.nextElementSibling; n && !n.classList.contains(SLOT) && !any; n = n.nextElementSibling) any = games.has(n as HTMLElement) && !(n as HTMLElement).hidden;
            hide(h, !any);
        });
        showFinishedLine(doc, games);
    });
}

export function initFollows(doc: Document, getStore: () => Store | null): void {
    const body = doc.body;
    const boxes = [...doc.querySelectorAll<HTMLInputElement>('input[data-follow]')];
    if (!boxes.length || body.dataset.followInit) return;
    body.dataset.followInit = '1';
    const store = (() => { try { return getStore(); } catch { return null; } })();
    const mine = readFollows(store);

    const panel = doc.getElementById('follow-groups');
    let teams: Record<string, string[]> = {};
    try { teams = JSON.parse(panel?.dataset.conferenceTeams ?? '{}'); } catch { /* no conference is known for a game: rivalries still work */ }
    const note = panel?.querySelector<HTMLElement>('[data-follow-count]');
    const arrange = panel?.dataset.conferenceTeams ? gameLists(doc, gamesOnPage(doc)) : null;

    const sections = [...doc.querySelectorAll<HTMLElement>('[data-follow-conference]')];
    let lead = sections[0];
    const rows = [...doc.querySelectorAll<HTMLElement>('[data-follow-rivalry]')];
    const render = () => {
        const inside = new Set([...mine.c].flatMap((c) => teams[c] ?? []));
        arrange?.((ids) => ids.some((id) => inside.has(id)) || mine.r.has(pair(ids)));
        const first = followedFirst(sections, (el) => mine.c.has(el.dataset.followConference!));
        if (first && first !== lead) {
            if (lead) prioritizeLogos(lead, 'lazy');
            prioritizeLogos(first, 'eager');
            lead = first;
        }
        if (note) { const n = mine.c.size + mine.r.size; note.textContent = n ? `(${n})` : ''; }
    };

    for (const box of boxes) {
        const [kind, id] = box.dataset.follow!.split(':') as ['c' | 'r', string];
        box.checked = mine[kind].has(id);
        box.disabled = false;
        box.addEventListener('change', () => {
            if (box.checked) mine[kind].add(id); else mine[kind].delete(id);
            try { store?.setItem(FOLLOW_KEY, JSON.stringify({ c: [...mine.c], r: [...mine.r] })); } catch { /* storage off: this page only */ }
            render();
        });
    }
    render();
    // once, on load: a row that jumped as its box was ticked would lose the reader's place
    if (mine.r.size) followedFirst(rows, (el) => mine.r.has(el.dataset.followRivalry!));
    if (panel) panel.style.visibility = '';
}
