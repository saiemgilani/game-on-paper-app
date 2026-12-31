import type { SplitAnswers } from '../utils/splitVotes';

// What the /admin/splits page does with answers in the browser, apart from the page so it can be tested.

const PARTS = ['votes', 'notes', 'levels', 'groups'] as const;
type Part = (typeof PARTS)[number];

export const blank = (): SplitAnswers => ({ votes: {}, notes: {}, levels: {}, groups: {} });
export const copyOf = (a?: Partial<SplitAnswers> | null): SplitAnswers =>
    ({ votes: { ...a?.votes }, notes: { ...a?.notes }, levels: { ...a?.levels }, groups: { ...a?.groups } });

const split = (f: string) => { const cut = f.indexOf('/'); return [f.slice(0, cut) as Part, f.slice(cut + 1)] as const; };
/** One answer, by its `part/key`. */
export const valueOf = (a: SplitAnswers, f: string): string | undefined => { const [part, key] = split(f); return PARTS.includes(part) ? a[part][key] : undefined; };
export function setValue(a: SplitAnswers, f: string, v: string | undefined) {
    const [part, key] = split(f);
    if (!PARTS.includes(part)) return;
    if (v === undefined) delete a[part][key]; else a[part][key] = v;
}

/** Answers and when each was saved (utils/splitVotes.ts SplitRecord). */
export interface Dated { answers: SplitAnswers; at: Record<string, number> }

/** `here` with every answer that is newer in `there`. The ones in `held` are not saved yet and stay as they are.
 *  `lost`: saved from here before, and missing or older in `there`, so to be sent again. */
export function merge(here: Dated, there: Dated, held: ReadonlySet<string>): Dated & { lost: string[] } {
    const answers = copyOf(here.answers);
    const at = { ...here.at };
    const lost: string[] = [];
    for (const f of new Set([...Object.keys(here.at), ...Object.keys(there.at)])) {
        const [a, b] = [here.at[f] ?? 0, there.at[f] ?? 0];
        if (b > a) at[f] = b;
        if (held.has(f)) continue;
        if (b > a) setValue(answers, f, valueOf(there.answers, f));
        else if (a > b) lost.push(f);
    }
    return { answers, at, lost };
}

/** What one tab keeps in the browser: its answers, plus those another tab has stored and not saved yet. `done` was
 *  just saved here, so it is no longer waiting, whoever stored it. */
export interface Draft extends Dated { touched: string[] }
export function draftOf(here: Dated, held: ReadonlySet<string>, stored: Draft | null, done: ReadonlySet<string>): Draft {
    if (!stored) return { answers: here.answers, at: here.at, touched: [...held] };
    const { answers, at } = merge(here, stored, held);
    const theirs = stored.touched.filter((f) => !held.has(f) && !done.has(f));
    for (const f of theirs) setValue(answers, f, valueOf(stored.answers, f));
    return { answers, at, touched: [...held, ...theirs] };
}

/** The level one person wants for an item: their vote on the item, else their vote on its group ('as' keeps today's). */
export function wanted(a: SplitAnswers, item: { id: string; level: string; group: string }): string | null {
    const g = a.groups[item.group];
    return a.levels[item.id] ?? (g === 'as' ? item.level : g ?? null);
}
