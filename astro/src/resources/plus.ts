// Game on Paper Plus ('gop-plus'): storage. The saved teams live in the SESSION KV beside Pro's rows,
// under their own prefix, keyed by the signed-in address (lowercased by normalizeEmail before it is
// signed into the cookie), so no two viewers share a key and no Pro key is reachable from here:
//
//   plus:teams:<email>   {cfb: ["<ESPN team id>", ...], nfl: [...], set: ["cfb", ...]}  (`set`: leagues ever saved)
//
// The daily export counter lives in R2 (PRO_BUCKET quota/plus/<sha256(email)>.json), not KV: it needs an atomic
// increment (claimExport). Anonymous viewers keep the saved list in localStorage only; nothing here sees them.

import { env } from 'cloudflare:workers';
import { mergeSavedTeams, parseSavedState, type SavedState, type SavedTeams } from '../utils/plus';

const kv = (): KVNamespace => (env as any).SESSION;
const teamsKey = (email: string) => `plus:teams:${email}`;

export async function readSavedState(email: string): Promise<SavedState> {
    return parseSavedState(email ? await kv().get(teamsKey(email), 'json') : null);
}

export async function readSavedTeams(email: string): Promise<SavedTeams> {
    return (await readSavedState(email)).teams;
}

/**
 * Writes the leagues present in `patch` (each cleaned) over the stored lists and returns the result: callers echo
 * what was stored, never what was sent. A league not in the patch keeps its stored list, so one device saving its
 * college list never overwrites an NFL list another device saved since.
 */
export async function writeSavedTeams(email: string, patch: unknown): Promise<SavedState> {
    const next = mergeSavedTeams(await readSavedState(email), patch);
    await kv().put(teamsKey(email), JSON.stringify({ ...next.teams, set: next.set }));
    return next;
}

/** CSV exports per subscriber per UTC day. Each one can cost a full processor run, so a subscription is not a way to
 * re-process every game on file. */
export const PLUS_EXPORTS_PER_DAY = 100;

const bucket = (): R2Bucket | undefined => (env as any).PRO_BUCKET;
const LOCAL = import.meta.env.DEV || import.meta.env.MODE === 'test';

async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The viewer's export counter in the PRO_BUCKET R2 (outside `pro/`, beside Pro's `quota/dl/`): `{day, n}`. */
export async function exportQuotaKey(email: string): Promise<string> {
    return `quota/plus/${await sha256Hex(email)}.json`;
}

export type ExportClaim = 'ok' | 'over' | 'busy';

/**
 * Take one of the viewer's daily exports before the game is processed: 'ok' (taken), 'over' (none left today) or
 * 'busy' (lost the race five times: answer a retryable 429, never a free file). Pro's claimDownload pattern: R2
 * commits `etagMatches` / `etagDoesNotMatch: '*'` atomically, so neither request rate nor a parallel burst can take
 * more slots than are left. KV cannot do this (one write per key per second, no compare-and-set, reads up to 60 s
 * stale). No bucket outside a Worker: no quota locally, none granted in production.
 */
export async function claimExport(email: string, now = new Date()): Promise<ExportClaim> {
    const b = bucket();
    if (!b) return LOCAL ? 'ok' : 'busy';
    const day = now.toISOString().slice(0, 10);
    const key = await exportQuotaKey(email);
    for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await b.get(key);
        const q = (cur ? await cur.json().catch(() => ({})) : {}) as { day?: string; n?: number };
        const n = q.day === day ? Number(q.n) || 0 : 0;
        if (n >= PLUS_EXPORTS_PER_DAY) return 'over';
        const put = await b.put(key, JSON.stringify({ day, n: n + 1 }), { onlyIf: cur ? { etagMatches: cur.etag } : { etagDoesNotMatch: '*' } });
        if (put) return 'ok';
    }
    return 'busy';
}

/** Give a slot back when no file came of it (no plays, a processor failure). Best effort: a lost race keeps the slot. */
export async function refundExport(email: string, now = new Date()): Promise<void> {
    const b = bucket();
    if (!b) return;
    const day = now.toISOString().slice(0, 10);
    const key = await exportQuotaKey(email);
    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const cur = await b.get(key);
            if (!cur) return;
            const q = (await cur.json().catch(() => ({}))) as { day?: string; n?: number };
            if (q.day !== day || !(Number(q.n) > 0)) return;
            if (await b.put(key, JSON.stringify({ day, n: Number(q.n) - 1 }), { onlyIf: { etagMatches: cur.etag } })) return;
        }
    } catch (e) {
        console.warn(`plus export refund: ${e}`);
    }
}
