// Game on Paper Plus ('gop-plus'): storage. The saved teams live in the SESSION KV beside Pro's rows,
// under their own prefix, keyed by the signed-in address (lowercased by normalizeEmail before it is
// signed into the cookie), so no two viewers share a key and no Pro key is reachable from here:
//
//   plus:teams:<email>   {cfb: ["<ESPN team id>", ...], nfl: [...], set: ["cfb", ...]}  (`set`: leagues ever saved)
//   plus:dl:<email>:<UTC day>   n, the day's CSV exports (two-day TTL)
//
// Anonymous viewers keep the same list in localStorage only; nothing here sees them.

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

const exportKey = (email: string, now: Date) => `plus:dl:${email}:${now.toISOString().slice(0, 10)}`;

/** Whether the viewer has exports left today. Read only: an export is counted once it succeeds (countExport). */
export async function exportAllowed(email: string, now = new Date()): Promise<boolean> {
    return (Number(await kv().get(exportKey(email, now))) || 0) < PLUS_EXPORTS_PER_DAY;
}

/**
 * Count one successful export against the viewer's day. A KV read-then-write counter, so it is a soft cap: a KV read
 * can be up to 60 s stale at another location and parallel requests can read the same count, so a burst can run some
 * way past it. That is fine for a rate limit (Pro's paid-file quota needs R2's atomic put; this does not). A write
 * KV refuses (one per key per second) is logged and dropped rather than failing a file that was already built.
 */
export async function countExport(email: string, now = new Date()): Promise<void> {
    const key = exportKey(email, now);
    try {
        const n = Number(await kv().get(key)) || 0;
        await kv().put(key, String(n + 1), { expirationTtl: 2 * 86_400 });
    } catch (e) {
        console.warn(`plus export count ${key}: ${e}`);
    }
}
