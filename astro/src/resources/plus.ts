// Game on Paper Plus ('gop-plus'): storage. The saved teams live in the SESSION KV beside Pro's rows,
// under their own prefix, keyed by the signed-in address (lowercased by normalizeEmail before it is
// signed into the cookie), so no two viewers share a key and no Pro key is reachable from here:
//
//   plus:teams:<email>   {cfb: ["<ESPN team id>", ...], nfl: [...]}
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
