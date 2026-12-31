import type { AdminUser } from './adminSession';
import data from '../admin/splitItems.json';

// Votes and comments on what should be Free, Plus or Pro (/admin/splits). Opinions only: no flag, lock or price reads
// them, and splitVotes.test.ts fails if anything outside the page, its API route and its tests imports this file.
//
// One record per voter in the GOP_ADMIN KV namespace. A record is written whole, so two people never overwrite each
// other; two tabs of one person are kept apart by `base` (see the API route).

export type Level = 'f' | 's' | 'p' | 'r';
export interface SplitOption { id: string; title: string; note: string }
export interface SplitQuestion { id: string; title: string; locked: string; free: string; now: string; rec: string; options: SplitOption[] }
export interface SplitSection { id: string; title: string; lead: string; items: SplitQuestion[] }
export interface SplitItem { id: string; level: Level | '-'; name: string; what: string; path: string; question: string }
export interface SplitGroup { id: string; title: string; items: SplitItem[] }
export const SPLITS = data as { asOf: string; questions: SplitSection[]; groups: SplitGroup[]; inLine: string[] };

export const LEVEL_NAME = { f: 'Free', s: 'Part Plus', p: 'Plus', r: 'Pro' } as const;
export const TODAY_NAME = { f: 'Free', s: 'Free with a Plus part', p: 'Plus', r: 'Pro', '-': 'Not set yet' } as const;
export const GROUP_VOTE = { as: 'As set today', f: 'All free', p: 'All Plus', r: 'All Pro' } as const;

export const PARTS = ['votes', 'notes', 'levels', 'groups'] as const;
export type SplitAnswers = Record<(typeof PARTS)[number], Record<string, string>>;
export interface SplitRecord extends SplitAnswers { user: string; name: string; role: AdminUser['role']; ts: number }

export const SPLIT_PREFIX = 'splitvote:';
export const splitKey = (user: string) => `${SPLIT_PREFIX}${user}`;
// Saves are automatic, one per burst of taps, so this allows far more than the Flags tab's limit.
export const SPLIT_LIMIT = { perWindow: 400, windowS: 600 } as const;
export const splitRateKey = (user: string, nowS: number) => `splitvote-rate:${user}:${Math.floor(nowS / SPLIT_LIMIT.windowS)}`;
export const NOTE_MAX = 2000;
export const GENERAL_MAX = 4000;

const choices = new Map(SPLITS.questions.flatMap((s) => s.items).map((q) => [q.id, new Set(q.options.map((o) => o.id))]));
const itemIds = new Set(SPLITS.groups.flatMap((g) => g.items.map((i) => i.id)));
const groupIds = new Set(SPLITS.groups.map((g) => g.id));
const isNoteKey = (k: string) => k === 'general' || choices.has(k)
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
    };
}

function readRecord(v: unknown): SplitRecord | null {
    const a = cleanAnswers(v);
    if (!a) return null;
    const r = v as Record<string, unknown>;
    if (typeof r.user !== 'string' || typeof r.name !== 'string' || typeof r.ts !== 'number') return null;
    return { user: r.user, name: r.name, role: r.role === 'owner' ? 'owner' : 'reviewer', ts: r.ts, ...a };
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
