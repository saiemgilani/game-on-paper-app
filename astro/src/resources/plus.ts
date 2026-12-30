// Game on Paper Plus ('gop-plus'): storage. The saved teams live in the SESSION KV beside Pro's rows,
// under their own prefix, keyed by the signed-in address (canonicalized by normalizeEmail before it is
// signed into the cookie), so no two viewers share a key and no Pro key is reachable from here:
//
//   plus:teams:<email>:<league>   ["<ESPN team id>", ...]   one key per league, so a save of one league never writes
//                                                          another's (KV reads can lag writes by up to 60 s elsewhere)
//   plus:players:<email>:<league> ["<player page id>", ...] starred basketball players ('starred-players-sync'), the same way
//   plus:alerts:<email>           {follows, devices}          alerts for followed teams and players (resources/followAlerts.ts)
//
// The daily export counter lives in R2 (PRO_BUCKET quota/plus/<sha256(email)>.json), not KV: it needs an atomic
// increment (claimExport). Anonymous viewers keep the saved list in localStorage only; nothing here sees them.

import { reservationWritten, versionedObject } from '../utils/r2Quota';
import { env } from 'cloudflare:workers';
import { parseSavedTeams, SAVED_TEAM_LEAGUES, type SavedState, type SavedTeamLeague, type SavedTeams } from '../utils/plus';
import { changeStars, cleanStars, type StarChange, type StarLeague } from '../utils/starredPlayers';

const kv = (): KVNamespace => (env as any).SESSION;
const teamsKey = (email: string, league: SavedTeamLeague) => `plus:teams:${email}:${league}`;

/** The stored lists, and the leagues ever saved (a key exists: an empty list there is a cleared list). */
/** `leagues`: the ones to read (the API passes those live for the request); any other reads as never saved, with no KV read. */
export async function readSavedState(email: string, leagues: ReadonlySet<string> = new Set(SAVED_TEAM_LEAGUES)): Promise<SavedState> {
    const teams = {} as SavedTeams;
    const set: SavedTeamLeague[] = [];
    // one key per league, read together: six leagues one after another would be six KV round trips per scoreboard sync
    const raws = await Promise.all(SAVED_TEAM_LEAGUES.map((lg) => (email && leagues.has(lg) ? kv().get(teamsKey(email, lg), 'json') : null)));
    SAVED_TEAM_LEAGUES.forEach((lg, i) => {
        teams[lg] = parseSavedTeams({ [lg]: raws[i] })[lg];
        if (raws[i] !== null) set.push(lg);
    });
    return { teams, set };
}

export async function readSavedTeams(email: string): Promise<SavedTeams> {
    return (await readSavedState(email)).teams;
}

/**
 * Writes only the leagues present in `patch` (each cleaned), each to its own key, and returns the stored state:
 * callers echo what was stored, never what was sent. One device saving its college list never writes the NFL key,
 * so a stale read of it can't put an old NFL list back.
 */
export async function writeSavedTeams(email: string, patch: unknown, leagues?: ReadonlySet<string>): Promise<SavedState> {
    const src = patch && typeof patch === 'object' ? patch as Record<string, unknown> : {};
    const cleaned = parseSavedTeams(src);
    const written = new Set<SavedTeamLeague>();
    for (const lg of SAVED_TEAM_LEAGUES) {
        if (!Object.hasOwn(src, lg) || (leagues && !leagues.has(lg))) continue;
        await kv().put(teamsKey(email, lg), JSON.stringify(cleaned[lg]));
        written.add(lg);
    }
    const state = await readSavedState(email, leagues);
    // a key just written may not read back at once elsewhere: what this call wrote is what it reports for those leagues
    for (const lg of written) state.teams[lg] = cleaned[lg];
    state.set = SAVED_TEAM_LEAGUES.filter((l) => written.has(l) || state.set.includes(l));
    return state;
}

const starsRow = (email: string, league: StarLeague) => `plus:players:${email}:${league}`;

/** A viewer's starred players in one league; `saved` is false when none was ever kept (an empty saved list is a cleared one). */
export async function readSavedStars(email: string, league: StarLeague): Promise<{ ids: string[]; saved: boolean }> {
    const raw = email ? await kv().get(starsRow(email, league), 'json') : null;
    // A damaged list is not an intentional clear. Do not overwrite it on
    // the next read-modify-write or report an empty list to other devices.
    if (raw !== null && (!Array.isArray(raw) || raw.some(id =>
        (typeof id !== 'string' && typeof id !== 'number') || !/^\d{1,12}$/.test(String(id))))) {
        throw new Error('Invalid saved players');
    }
    return { ids: cleanStars(raw), saved: raw !== null };
}

/** Adds and drops starred players in one league's list; answers what was stored, never what was sent.
 * ponytail: read-modify-write, so two devices starring in the same second can lose one star (KV has no compare-and-swap). */
export async function changeSavedStars(email: string, league: StarLeague, change: StarChange, signal?: AbortSignal): Promise<{ ids: string[]; saved: boolean }> {
    const clean = changeStars((await readSavedStars(email, league)).ids, change);
    signal?.throwIfAborted();
    await kv().put(starsRow(email, league), JSON.stringify(clean));
    return { ids: clean, saved: true };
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

// An earlier request can reach storage after tomorrow's first export. Never roll that balance back.
async function exportCount(cur: R2ObjectBody | null, key: string, day: string): Promise<number | null> {
    if (cur === null) return 0;
    if (!versionedObject(cur, key)) return null;
    const q = await cur.json<{ day?: unknown; n?: unknown }>().catch(() => null);
    if (!q || typeof q.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(q.day) || q.day > day
        || !Number.isFinite(Date.parse(q.day)) || !new Date(q.day).toISOString().startsWith(q.day)
        || typeof q.n !== 'number' || !Number.isSafeInteger(q.n) || q.n < 0) return null;
    return q.day === day ? q.n : 0;
}

/** Today's CSV exports, as claimExport counts them (for /account). */
export async function readExportUsage(email: string, now = new Date()): Promise<number> {
    const key = await exportQuotaKey(email);
    const cur = await bucket()?.get(key);
    const n = cur === undefined ? null : await exportCount(cur, key, now.toISOString().slice(0, 10));
    if (n === null) throw new Error('Export usage unavailable');
    return n;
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
        const n = await exportCount(cur, key, day);
        if (n === null) return 'busy';
        if (n >= PLUS_EXPORTS_PER_DAY) return 'over';
        const body = JSON.stringify({ day, n: n + 1 });
        const put = await b.put(key, body, { onlyIf: cur ? { etagMatches: cur.etag } : { etagDoesNotMatch: '*' } });
        if (put !== null) return reservationWritten(put, key, body, cur?.etag) ? 'ok' : 'busy';
    }
    return 'busy';
}

/**
 * Give a slot back when no file came of it (no plays, a processor failure). `claimedAt` is when the slot was taken: a
 * request that crossed midnight UTC refunds nothing, since the counter is a new day's by then. Best effort: a lost
 * race keeps the slot.
 */
export async function refundExport(email: string, claimedAt: Date): Promise<void> {
    const now = claimedAt;
    const b = bucket();
    if (!b) return;
    const day = now.toISOString().slice(0, 10);
    const key = await exportQuotaKey(email);
    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const cur = await b.get(key);
            if (!cur) return;
            const n = await exportCount(cur, key, day);
            if (n === null || n === 0) return;
            const result = await b.put(key, JSON.stringify({ day, n: n - 1 }), { onlyIf: { etagMatches: cur.etag } });
            if (result !== null) return;
        }
    } catch {
        console.warn('plus export refund failed');
    }
}
