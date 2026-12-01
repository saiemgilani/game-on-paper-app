// Game on Paper Plus ('gop-plus'): storage. The saved teams live in the SESSION KV beside Pro's rows,
// under their own prefix, keyed by the signed-in address (lowercased by normalizeEmail before it is
// signed into the cookie), so no two viewers share a key and no Pro key is reachable from here:
//
//   plus:teams:<email>   {cfb: ["<ESPN team id>", ...], nfl: [...]}
//   plus:dl:<email>:<UTC day>   n, the day's CSV exports (two-day TTL)
//
// Anonymous viewers keep the same list in localStorage only; nothing here sees them.

import { env } from 'cloudflare:workers';
import { parseSavedTeams, type SavedTeams } from '../utils/plus';

const kv = (): KVNamespace => (env as any).SESSION;
const teamsKey = (email: string) => `plus:teams:${email}`;

export async function readSavedTeams(email: string): Promise<SavedTeams> {
    return parseSavedTeams(email ? await kv().get(teamsKey(email), 'json') : null);
}

/** Writes the cleaned list and returns it: callers echo what was stored, never what was sent. */
export async function writeSavedTeams(email: string, raw: unknown): Promise<SavedTeams> {
    const teams = parseSavedTeams(raw);
    await kv().put(teamsKey(email), JSON.stringify(teams));
    return teams;
}

/** CSV exports per subscriber per UTC day. Each one can cost a full processor run, so a subscription is not a way to
 * re-process every game on file. */
export const PLUS_EXPORTS_PER_DAY = 100;

/**
 * Count one export against the viewer's day; false = over the cap (nothing counted). Counted before the game is
 * processed, since processing is the cost. A KV counter, so two parallel requests can both take the last slot: a soft
 * cap that is off by a request at most, which is fine for a rate limit (Pro's paid-file quota needs R2's atomic put;
 * this does not).
 */
export async function claimExport(email: string, now = new Date()): Promise<boolean> {
    const key = `plus:dl:${email}:${now.toISOString().slice(0, 10)}`;
    const n = Number(await kv().get(key)) || 0;
    if (n >= PLUS_EXPORTS_PER_DAY) return false;
    await kv().put(key, String(n + 1), { expirationTtl: 2 * 86_400 });
    return true;
}
