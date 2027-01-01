import type { AdminUser } from './adminSession';
import data from '../admin/splitItems.json';
import { PLUS_BOARD_VIEWS } from './plus';
import { CHART_COSTS, STAT_SCOPES, STATS } from './splitStats';

// Votes and comments on what should be Free, Plus or Pro (/admin/splits). Opinions only: no flag, lock or price reads
// them, and splitVotes.test.ts fails if anything outside the page, its API route and its tests imports this file.
//
// One record per voter in the GOP_ADMIN KV namespace, so two people never overwrite each other. KV has no conditional
// write, and another location can read a minute-old record, so one person's two devices can still drop each other's
// answers. Every answer therefore carries the time it was saved (`at`): the newer one wins, and a page that finds one
// of its saved answers missing or older in the store sends it again with its first time (admin/splitState.ts).

export type Level = 'f' | 's' | 'p' | 'r';
/** A page's desktop picture (public/assets/img/splits), and the clicks to it (utils/splitSteps.ts). `id`: an item, whose name and clicks these are. */
export interface SplitPicture { pic: string; name: string; go: string; id: string }
export interface SplitOption { id: string; title: string; note: string }
export interface SplitQuestion { id: string; title: string; locked: string; free: string; now: string; rec: string; options: SplitOption[]; pics: SplitPicture[] }
export interface SplitSection { id: string; title: string; lead: string; items: SplitQuestion[] }
export interface SplitItem { id: string; level: Level | '-'; name: string; what: string; path: string; question: string; go: string; pic: string; nopic: string; seasons: boolean; /** Finished, and can go public on its own: '' when Claude suggests it, else what it waits for. */ open?: string }
export interface SplitGroup { id: string; title: string; items: SplitItem[] }
export const SPLITS = data as { asOf: string; questions: SplitSection[]; groups: SplitGroup[]; inLine: string[]; statPics: SplitPicture[] };

export const LEVEL_NAME = { f: 'Free', s: 'Part Plus', p: 'Plus', r: 'Pro' } as const;
export const TODAY_NAME = { f: 'Free', s: 'Free with a Plus part', p: 'Plus', r: 'Pro', '-': 'Not set yet' } as const;
export const GROUP_VOTE = { as: 'As set today', f: 'All free', p: 'All Plus', r: 'All Pro' } as const;

/** Whether a finished preview should go public. */
export const OPEN_VOTE = { y: 'Make it public', n: 'Not yet' } as const;

export const STAT_VOTE = { f: 'Free', p: 'Plus' } as const;

/** What becomes of a ready-made chart. */
export const CHART_VOTE = { f: 'Keep free', p: 'Plus', x: 'Remove' } as const;
/** What a page or stat does with past seasons, whatever this season is. */
export const PAST_VOTE = { f: 'Free', t: 'Top 25 free', l: 'Last season free, older Plus', p: 'Plus' } as const;

export const PARTS = ['votes', 'notes', 'levels', 'groups', 'stats', 'past', 'charts', 'open'] as const;
export type SplitAnswers = Record<(typeof PARTS)[number], Record<string, string>>;
/** `at` holds `part/key`, for a cleared answer too, so an old copy never brings it back. */
export interface SplitRecord extends SplitAnswers { user: string; name: string; role: AdminUser['role']; ts: number; at: Record<string, number> }
/** One answer to save; `v` null clears it. `at` only when it was saved before and the store has lost it. */
export interface SplitChange { f: string; v: string | null; at?: number }

export const SPLIT_PREFIX = 'splitvote:';
export const splitKey = (user: string) => `${SPLIT_PREFIX}${user}`;
// Saves are automatic, one per burst of taps, so this allows far more than the Flags tab's limit.
export const SPLIT_LIMIT = { perWindow: 400, windowS: 600 } as const;
export const splitRateKey = (user: string, nowS: number) => `splitvote-rate:${user}:${Math.floor(nowS / SPLIT_LIMIT.windowS)}`;
/** Answers in one save, and comments among them, so that the longest still fit SPLIT_BODY_MAX. The page sends the rest right after. */
export const CHANGES_MAX = 400;
export const NOTES_PER_SAVE = 30;
export const SPLIT_BODY_MAX = 256 * 1024;
export const NOTE_MAX = 2000;
export const GENERAL_MAX = 4000;

const choices = new Map(SPLITS.questions.flatMap((s) => s.items).map((q) => [q.id, new Set(q.options.map((o) => o.id))]));
const itemIds = new Set(SPLITS.groups.flatMap((g) => g.items.map((i) => i.id)));
const openIds = new Set(SPLITS.groups.flatMap((g) => g.items.filter((i) => i.open !== undefined).map((i) => i.id)));
const groupIds = new Set(SPLITS.groups.map((g) => g.id));
const chartKeys = new Set(CHART_COSTS.map((c) => c.key));
const statKeys = new Set(STATS.map((s) => s.k));
const familyIds = new Set(STAT_SCOPES.flatMap((s) => s.families.map((f) => f.id)));
/** Past seasons are chosen for a group of pages (g_), a page (f_), a family of stats (a_) or one stat with all its parts (s_). */
const pastKeys = new Set([
    ...SPLITS.groups.filter((g) => g.items.some((i) => i.seasons)).flatMap((g) => [`g_${g.id}`, ...g.items.filter((i) => i.seasons).map((i) => `f_${i.id}`)]),
    ...STAT_SCOPES.flatMap((s) => s.families.flatMap((f) => [`a_${f.id}`, ...f.rows.map((r) => `s_${r.id}`)])),
]);
const boardsPlus = new Set(['board-coaches', ...Object.values(PLUS_BOARD_VIEWS).map((v) => v.flag)]);
/** What a page's past seasons are set to today, once Plus opens. */
export const pastToday = (i: SplitItem): keyof typeof PAST_VOTE => (i.level === 'p' || i.level === 'r' || boardsPlus.has(i.id) ? 'p'
    : i.id === 'board-team-stats' || i.id === 'board-player-stats' ? 't' : 'f');
const isNoteKey = (k: string) => k === 'general' || choices.has(k) || (k.startsWith('s_') && familyIds.has(k.slice(2)))
    || (k.startsWith('f_') && itemIds.has(k.slice(2))) || (k.startsWith('g_') && groupIds.has(k.slice(2)));
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The answers in `v` that this page asks for, or null when it isn't shaped like answers at all. An answer to a
 *  question or item that has since left the page is dropped, so an old record never breaks a new list. */
export function cleanAnswers(v: unknown): SplitAnswers | null {
    if (!plain(v) || PARTS.some((p) => v[p] !== undefined && !plain(v[p]))) return null;
    const keep = (part: (typeof PARTS)[number], ok: (k: string, x: string) => boolean) => Object.fromEntries(
        Object.entries((v[part] ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && ok(e[0], e[1])),
    );
    const notes = Object.entries(keep('notes', (k) => isNoteKey(k)))
        .map(([k, x]) => [k, x.replace(/\u0000/g, '').slice(0, k === 'general' ? GENERAL_MAX : NOTE_MAX).toWellFormed()])
        .filter(([, x]) => x.trim());
    return {
        votes: keep('votes', (k, x) => choices.get(k)?.has(x) === true),
        notes: Object.fromEntries(notes),
        levels: keep('levels', (k, x) => itemIds.has(k) && Object.hasOwn(LEVEL_NAME, x)),
        groups: keep('groups', (k, x) => groupIds.has(k) && Object.hasOwn(GROUP_VOTE, x)),
        stats: keep('stats', (k, x) => statKeys.has(k) && Object.hasOwn(STAT_VOTE, x)),
        past: keep('past', (k, x) => pastKeys.has(k) && Object.hasOwn(PAST_VOTE, x)),
        charts: keep('charts', (k, x) => chartKeys.has(k) && Object.hasOwn(CHART_VOTE, x)),
        open: keep('open', (k, x) => openIds.has(k) && Object.hasOwn(OPEN_VOTE, x)),
    };
}

const known = (f: string) => {
    const [part, key] = [f.slice(0, f.indexOf('/')), f.slice(f.indexOf('/') + 1)];
    return part === 'votes' ? choices.has(key) : part === 'notes' ? isNoteKey(key) : part === 'levels' ? itemIds.has(key)
        : part === 'groups' ? groupIds.has(key) : part === 'stats' ? statKeys.has(key) : part === 'past' ? pastKeys.has(key) : part === 'open' ? openIds.has(key) : part === 'charts' && chartKeys.has(key);
};
const time = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

/** The changes in a request body, or null when it isn't a list of them. Ones this page doesn't ask for are dropped. */
export function readChanges(v: unknown): SplitChange[] | null {
    if (!Array.isArray(v) || v.length > CHANGES_MAX) return null;
    if (!v.every((c) => plain(c) && typeof c.f === 'string' && (c.v === null || typeof c.v === 'string') && (c.at === undefined || time(c.at)))) return null;
    if ((v as SplitChange[]).filter((c) => c.f.startsWith('notes/')).length > NOTES_PER_SAVE) return null;
    return (v as SplitChange[]).filter((c) => known(c.f));
}

/** `had` with the changes in it. A new answer is stamped `now`; one sent again keeps its time, and loses to a newer one. */
export function applyChanges(had: SplitRecord | null, changes: SplitChange[], now: number): SplitAnswers & { at: Record<string, number> } {
    const out: SplitAnswers = { votes: { ...had?.votes }, notes: { ...had?.notes }, levels: { ...had?.levels }, groups: { ...had?.groups }, stats: { ...had?.stats }, past: { ...had?.past }, charts: { ...had?.charts }, open: { ...had?.open } };
    const at = { ...had?.at };
    for (const c of changes) {
        const cut = c.f.indexOf('/');
        const [part, key] = [c.f.slice(0, cut) as (typeof PARTS)[number], c.f.slice(cut + 1)];
        const old = at[c.f] ?? 0;
        if (c.at !== undefined && c.at <= old) continue;
        const v = c.v === null ? undefined : cleanAnswers({ [part]: { [key]: c.v } })![part][key];
        if (v !== undefined) out[part][key] = v;
        else if (c.v === null || (part === 'notes' && !c.v.trim())) delete out[part][key];
        else continue;
        at[c.f] = c.at ?? Math.max(now, old + 1);
    }
    return { ...out, at };
}

function readRecord(v: unknown): SplitRecord | null {
    const a = cleanAnswers(v);
    if (!a) return null;
    const r = v as Record<string, unknown>;
    if (typeof r.user !== 'string' || typeof r.name !== 'string' || typeof r.ts !== 'number') return null;
    const at = Object.fromEntries(Object.entries(plain(r.at) ? r.at : {}).filter((e): e is [string, number] => known(e[0]) && time(e[1])));
    return { user: r.user, name: r.name, role: r.role === 'owner' ? 'owner' : 'reviewer', ts: r.ts, at, ...a };
}

export const loadSplit = async (kv: KVNamespace, user: string) => readRecord(await kv.get(splitKey(user), { type: 'json' }));

/** Everyone's answers, by name. */
export async function loadSplits(kv: KVNamespace): Promise<SplitRecord[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await kv.list({ prefix: SPLIT_PREFIX, cursor });
        keys.push(...page.keys.map((k) => k.name));
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    const rows = await Promise.all(keys.map(async (k) => readRecord(await kv.get(k, { type: 'json' }))));
    return rows.filter((r): r is SplitRecord => r !== null).sort((a, b) => a.name.localeCompare(b.name));
}
