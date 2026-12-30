// 'nba-team-cap-sheet' (ACC-0375): gop_team_cap.json, a private asset on the nba_cap_sheets release of
// sportsdataverse/nba-cap-data, read server-side with the read-only NBA_CAP_DATA_TOKEN secret and kept in memory
// for 6 hours per isolate; while a re-read fails, the last copy serves until 24 hours old, retried once a minute.
// The token goes to api.github.com only (no redirect followed with it) and never leaves this module: never logged, never in a URL, never in a response;
// plain fetch, not wrappedFetch/timedFetch, which record URLs and headers into telemetry.
import { getSecret } from 'astro:env/server';
import { isCapFile, type CapFile } from '../utils/nbaCap';

const CAP_TAG = 'nba_cap_sheets';
export const CAP_RELEASE_URL = `https://api.github.com/repos/sportsdataverse/nba-cap-data/releases/tags/${CAP_TAG}`;
const CAP_ASSET = 'gop_team_cap.json';
export const CAP_TTL_MS = 6 * 60 * 60 * 1000;

export type CapRead = { ok: true; file: CapFile; stale?: true } | { ok: false; reason: 'unconfigured' | 'unavailable' };

type Failure = 'release-denied' | 'release-limited' | 'release-not-found' | 'release-read' | 'asset-lookup' | 'asset-read' | 'invalid-file';
type CapInspection = CapRead & { failure?: Failure; digestVerified?: boolean };
let lastFailure: Failure | undefined;
let memo: { at: number; file: CapFile; digestVerified: boolean } | null = null;
/** When the last read failed: no retry for a minute, so an outage costs one GitHub round trip a minute per isolate, not one per view. */
let failedAt = -Infinity;
const RETRY_MS = 60_000;
const FETCH_MS = 5_000;
/** How old a copy may get while reads fail; past it the page is the 404 again (and an admin's notice). */
const STALE_MS = 24 * 60 * 60 * 1000;
/** Tests only: forget the in-memory copy. */
export const resetCapMemo = (): void => { memo = null; lastFailure = undefined; failedAt = -Infinity; inflight = null; };
/** One re-read per isolate at a time: concurrent views wait on it, so an expiry is one GitHub round trip and an older read never lands after a newer one. */
let inflight: Promise<CapInspection> | null = null;


/** The cap file, from memory while under 6 hours old, else from the release. A missing token or any failure is a reason, never a throw. */
export async function readCapFile(now = Date.now()): Promise<CapRead> {
    const { failure: _, digestVerified: _digest, ...result } = await inspectCapFile(now);
    return result;
}

/** Owner diagnostics use the same read and retry budget. Never expose an exception or private URL. */
export async function inspectCapFile(now = Date.now()): Promise<CapInspection> {
    const token = getSecret('NBA_CAP_DATA_TOKEN');
    if (!token) return { ok: false, reason: 'unconfigured' };
    if (memo && now - memo.at < CAP_TTL_MS) return { ok: true, file: memo.file, digestVerified: memo.digestVerified };
    const stale = (): CapInspection => memo && now - memo.at < STALE_MS
        ? { ok: true, file: memo.file, digestVerified: memo.digestVerified, stale: true, failure: lastFailure }
        : { ok: false, reason: 'unavailable', failure: lastFailure };
    if (now - failedAt < RETRY_MS) return stale();
    return (inflight ??= refresh(token, now, stale).finally(() => { inflight = null; }));
}

async function refresh(token: string, now: number, stale: () => CapInspection): Promise<CapInspection> {
    const auth = { Authorization: `Bearer ${token}`, 'User-Agent': 'game-on-paper', 'X-GitHub-Api-Version': '2022-11-28' };
    let stage: Failure = 'release-read';
    try {
        const rel = await fetch(CAP_RELEASE_URL, { headers: { ...auth, Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
        if (!rel.ok) {
            // A private release can return 404 for an unauthorized caller.
            // Keep the cause ambiguous and never inspect the error body.
            if (rel.status === 429 || (rel.status === 403 && rel.headers.get('x-ratelimit-remaining') === '0'))
                stage = 'release-limited';
            else if (rel.status === 401 || rel.status === 403) stage = 'release-denied';
            else if (rel.status === 404) stage = 'release-not-found';
            throw new Error('Release unavailable');
        }
        const release = await rel.json() as {
            tag_name: string; draft: boolean;
            assets?: { name: string; url: string; state: string; size: number; digest?: string | null }[];
        };
        if (release.tag_name !== CAP_TAG || release.draft !== false) throw new Error('Unexpected cap release');
        stage = 'asset-lookup';
        const matches = release.assets?.filter(a => a.name === CAP_ASSET);
        const asset = matches?.length === 1 ? matches[0] : null;
        if (asset?.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0
            || (asset.digest != null && (typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)))
            || typeof asset.url !== 'string' || !/^https:\/\/api\.github\.com\/repos\/sportsdataverse\/nba-cap-data\/releases\/assets\/[1-9]\d*$/.test(asset.url))
            throw new Error('Unexpected cap release asset');
        // The asset URL answers 302 to a signed storage URL; follow it by hand so the token never goes past GitHub's API.
        stage = 'asset-read';
        let res = await fetch(asset.url, { headers: { ...auth, Accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_MS) });
        const to = res.status === 302 ? res.headers.get('location') : null;
        if (to) {
            const storage = new URL(to);
            if (storage.protocol !== 'https:' || storage.username || storage.password || storage.port
                || !['objects.githubusercontent.com', 'release-assets.githubusercontent.com'].includes(storage.hostname))
                throw new Error('Unexpected asset location');
            res = await fetch(to, { headers: { Accept: 'application/octet-stream', 'User-Agent': 'game-on-paper' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
        }
        if (!res.ok) throw new Error(`asset answered ${res.status}`);
        const body = await res.arrayBuffer();
        if (body.byteLength !== asset.size) throw new Error('Incomplete asset');
        // A replacement can have exactly the same length. When GitHub
        // supplies a digest, verify the downloaded bytes before decoding.
        if (asset.digest) {
            const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
            const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
            if (asset.digest !== 'sha256:' + hex) throw new Error('Asset does not match release');
        }
        stage = 'invalid-file';
        const file: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        if (!isCapFile(file)) throw new Error('asset is not a cap file');
        lastFailure = undefined;
        // Keep the verification result with the served bytes, including on fallback.
        const digestVerified = asset.digest != null;
        memo = { at: now, file, digestVerified };
        return { ok: true, file, digestVerified };
    } catch {
        lastFailure = stage;
        console.error('[nba-cap] ' + stage);
        failedAt = now;
        // A stale copy beats a 404 while GitHub is down.
        return stale();
    }
}
