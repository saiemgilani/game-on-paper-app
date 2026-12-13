// 'nba-team-cap-sheet' (ACC-0375): gop_team_cap.json, a private asset on the nba_cap_sheets release of
// sportsdataverse/nba-cap-data, read server-side with the read-only NBA_CAP_DATA_TOKEN secret and kept in memory
// for 6 hours per isolate. The token never leaves this module: never logged, never in a URL, never in a response;
// plain fetch, not wrappedFetch/timedFetch, which record URLs and headers into telemetry.
import { getSecret } from 'astro:env/server';
import type { CapFile } from '../utils/nbaCap';

export const CAP_RELEASE_URL = 'https://api.github.com/repos/sportsdataverse/nba-cap-data/releases/tags/nba_cap_sheets';
export const CAP_ASSET = 'gop_team_cap.json';
export const CAP_TTL_MS = 6 * 60 * 60 * 1000;

export type CapRead = { ok: true; file: CapFile } | { ok: false; reason: 'unconfigured' | 'unavailable' };

let memo: { at: number; file: CapFile } | null = null;
/** When the last read failed: no retry for a minute, so an outage costs one GitHub round trip a minute per isolate, not one per view. */
let failedAt = -Infinity;
const RETRY_MS = 60_000;
const FETCH_MS = 5_000;
/** Tests only: forget the in-memory copy. */
export const resetCapMemo = (): void => { memo = null; failedAt = -Infinity; };

const isCapFile = (v: any): v is CapFile => !!v && typeof v === 'object' && typeof v.as_of_date === 'string'
    && Array.isArray(v.seasons) && Array.isArray(v.teams) && Array.isArray(v.admin_only_fields);

/** The cap file, from memory while under 6 hours old, else from the release. A missing token or any failure is a reason, never a throw. */
export async function readCapFile(now = Date.now()): Promise<CapRead> {
    if (memo && now - memo.at < CAP_TTL_MS) return { ok: true, file: memo.file };
    const token = getSecret('NBA_CAP_DATA_TOKEN');
    if (!token) return { ok: false, reason: 'unconfigured' };
    if (now - failedAt < RETRY_MS) return memo ? { ok: true, file: memo.file } : { ok: false, reason: 'unavailable' };
    const auth = { Authorization: `Bearer ${token}`, 'User-Agent': 'game-on-paper', 'X-GitHub-Api-Version': '2022-11-28' };
    try {
        const rel = await fetch(CAP_RELEASE_URL, { headers: { ...auth, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(FETCH_MS) });
        if (!rel.ok) throw new Error(`release answered ${rel.status}`);
        const asset = ((await rel.json()) as { assets?: { name: string; url: string }[] }).assets?.find((a) => a.name === CAP_ASSET);
        if (!asset?.url?.startsWith('https://api.github.com/')) throw new Error(`no ${CAP_ASSET} on the release`);
        // The asset URL answers 302 to a signed storage URL; follow it by hand so the token never goes past GitHub's API.
        let res = await fetch(asset.url, { headers: { ...auth, Accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_MS) });
        const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (to) res = await fetch(to, { headers: { Accept: 'application/octet-stream', 'User-Agent': 'game-on-paper' }, signal: AbortSignal.timeout(FETCH_MS) });
        if (!res.ok) throw new Error(`asset answered ${res.status}`);
        const file = await res.json();
        if (!isCapFile(file)) throw new Error('asset is not a cap file');
        memo = { at: now, file };
        return { ok: true, file };
    } catch (e) {
        console.error(`[nba-cap] ${e instanceof Error ? e.message : 'read failed'}`);
        failedAt = now;
        // A stale copy beats a 404 while GitHub is down.
        return memo ? { ok: true, file: memo.file } : { ok: false, reason: 'unavailable' };
    }
}
