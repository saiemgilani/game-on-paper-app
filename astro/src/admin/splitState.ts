import type { SplitAnswers } from '../utils/splitVotes';

// What the /admin/splits page does with answers in the browser, apart from the page so it can be tested.

const PARTS = ['votes', 'notes', 'levels', 'groups'] as const;
type Part = (typeof PARTS)[number];

export const blank = (): SplitAnswers => ({ votes: {}, notes: {}, levels: {}, groups: {} });
export const copyOf = (a?: Partial<SplitAnswers> | null): SplitAnswers =>
    ({ votes: { ...a?.votes }, notes: { ...a?.notes }, levels: { ...a?.levels }, groups: { ...a?.groups } });

/** `stored` with this page's own unsaved changes on top. `touched` holds `part/key`; a touched key that is gone from
 *  `mine` was cleared here, so it is cleared in the result too. */
export function overlay(stored: SplitAnswers, mine: SplitAnswers, touched: Iterable<string>): SplitAnswers {
    const out = copyOf(stored);
    for (const t of touched) {
        const cut = t.indexOf('/');
        const part = t.slice(0, cut) as Part;
        const key = t.slice(cut + 1);
        if (!PARTS.includes(part)) continue;
        if (mine[part][key] === undefined) delete out[part][key];
        else out[part][key] = mine[part][key];
    }
    return out;
}

/** The level one person wants for an item: their vote on the item, else their vote on its group ('as' keeps today's). */
export function wanted(a: SplitAnswers, item: { id: string; level: string; group: string }): string | null {
    const g = a.groups[item.group];
    return a.levels[item.id] ?? (g === 'as' ? item.level : g ?? null);
}
