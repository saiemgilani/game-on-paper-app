import { env } from 'cloudflare:workers'
import { FLAGS } from '../utils/features'

/**
 * 'live-shared-copy' (F5, ClaudeCowork notes/2026-12-07-api-5x-gop-readiness.md): one processed copy of a live game for
 * every viewer, kept in R2 (global and strongly consistent), instead of one per colo's edge cache. A CFB live game was
 * computed 0.83 times a minute (p90 1.9) with the edge cache alone, and 35% of those calls answered 503 busy.
 *
 * Global, not per viewer: the copy is shared, so the flag is read from FLAGS alone (an admin's ?flags= override cannot
 * reach the processor read). Off: never called, so no R2 read or write and no X-GOP-Live header (python/app.py
 * live_games_capped) -- the processor call is today's, byte for byte.
 */
export const LIVE_COPY_FLAG = 'live-shared-copy';
export const liveCopyOn = (): boolean => FLAGS[LIVE_COPY_FLAG] === 'on';

/** ESPN calls the game in progress (state 'in': halftime and a mid-game delay too), so it is read through the shared copy */
export const isLiveGame = (comp: any): boolean => comp?.status?.type?.state === 'in';

/** the oldest copy served when a refresh fails (the processor's live cap refused it, or it errored): ten minutes */
export const LIVE_STALE_MAX_MS = 10 * 60 * 1000;
const R2_WAIT_MS = 2000;
const within = <T,>(p: Promise<T>, what: string): Promise<T> => Promise.race([p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`live copy ${what} took over ${R2_WAIT_MS} ms`)), R2_WAIT_MS))]);

export const liveKey = (league: string, gameId: string | number) => `processed/live/${league}/${gameId}.json.gz`;

interface Kept { text: string; etag: string; uploadedMs: number; computedMs: number; processor: string }

async function readLive(key: string): Promise<Kept | null> {
    try {
        return await within((async () => {
            const obj = await (env as any).PRO_BUCKET?.get(key);
            if (!obj) return null;
            const text = await new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).text();
            const uploadedMs = new Date(obj.uploaded).getTime();
            const computedMs = Number(obj.customMetadata?.computed);
            return { text, etag: obj.etag, uploadedMs, computedMs: Number.isFinite(computedMs) ? computedMs : uploadedMs, processor: obj.customMetadata?.processor ?? '' };
        })(), 'read');
    } catch (e) {
        console.warn(`live copy read failed for ${key}: ${e}`);
        return null; // R2 is a shortcut: a failed read processes as before
    }
}

const gzip = (text: string): Promise<ArrayBuffer> => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/**
 * Claim the refresh of a stale copy: rewrite it, only if nobody else has since (its etag). The rewrite makes it fresh for
 * every other viewer while the claimer computes, so one viewer computes and the rest serve this copy. The payload gains a
 * trailing space (JSON ignores it): R2's etag is the content's MD5, so rewriting the same bytes would keep the etag and
 * every viewer's claim would succeed. It is stamped with this deploy's processor version, so a copy from before a deploy is
 * claimed once too, not computed by every viewer (its old payload stands in for one compute). A failed claim (R2 down)
 * counts as won: the viewer computes, as before.
 */
async function claim(key: string, kept: Kept, processor: string): Promise<boolean> {
    try {
        return await within((env as any).PRO_BUCKET.put(key, await gzip(`${kept.text} `), {
            onlyIf: { etagMatches: kept.etag },
            customMetadata: { processor, computed: String(kept.computedMs) },
        }), 'claim') !== null; // null: the precondition failed, another viewer claimed it first
    } catch (e) {
        console.warn(`live copy claim failed for ${key}: ${e}`);
        return true;
    }
}

async function writeLive(key: string, text: string, processor: string): Promise<void> {
    try {
        await within((async () => {
            await (env as any).PRO_BUCKET.put(key, await gzip(text), { customMetadata: { processor, computed: String(Date.now()) } });
        })(), 'write');
    } catch (e) {
        console.warn(`live copy write failed for ${key}: ${e}`);
    }
}

/** A failed refresh the last copy may stand in for: the processor busy or refusing (503, the live cap), timed out (504),
 * or unreachable (a thrown fetch, nginx's 502, Cloudflare's 520-527 for a host that is down or hung). Any other answer (a
 * 4xx, a 500 every time) is the game's own failure and stands. */
const passing = (e: unknown): boolean => {
    const status = (e as { status?: unknown })?.status;
    return typeof status !== 'number' || [502, 503, 504].includes(status) || (status >= 520 && status <= 527);
};

export interface LiveRead {
    text: string;
    /** an old copy: served because the refresh failed, or computed over two TTLs ago */
    stale: boolean;
    /** keeps a freshly computed payload as the shared copy: call it once the payload has parsed (a no-op otherwise) */
    keep: () => Promise<void>;
}

/**
 * A live game's processor payload through the shared copy. Fresh (younger than `ttlSeconds`, the game page's live TTL,
 * from this processor version): served, no processor call. Stale: one viewer claims the refresh and computes, the others
 * serve the stale copy meanwhile. When the refresh fails passing (the box's live cap refused it, a busy or unreachable
 * processor) a copy under LIVE_STALE_MAX_MS is served instead, `stale`, and the claim holds the next try off for a TTL
 * (the other viewers then serve it too, marked `stale` once it was computed over two TTLs ago). A failure that is not
 * passing stands for the viewer who claimed; the others serve the claimed copy for that TTL.
 * A computed payload is kept only through `keep`, once the caller has rendered it, as a settled final's is.
 * shortcut: a game with no copy yet (its first live view) is computed by every concurrent viewer once; a create-only claim
 * would cover it, if the minute after kickoff ever shows up in the request log.
 */
export async function sharedLiveCopy(league: string, gameId: string | number, ttlSeconds: number, processor: string,
    compute: () => Promise<string>): Promise<LiveRead> {
    const key = liveKey(league, gameId);
    const kept = await readLive(key);
    const now = Date.now();
    const noop = async () => {};
    // a copy computed over two TTLs ago (its refreshes are failing: a claim keeps it looking fresh) is marked for every
    // viewer, not only the one whose refresh failed; one TTL plus a compute is a normal refresh in flight
    const served = (k: Kept) => ({ text: k.text, stale: now - k.computedMs > 2 * ttlSeconds * 1000, keep: noop });
    if (kept !== null && kept.processor === processor && now - kept.uploadedMs < ttlSeconds * 1000) return served(kept);
    // any copy is claimed, however old, so a burst of viewers on a game nobody watched for a while computes once
    if (kept !== null && !(await claim(key, kept, processor))) return served(kept);
    let text: string;
    try {
        text = await compute();
    } catch (e) {
        if (kept !== null && now - kept.computedMs < LIVE_STALE_MAX_MS && passing(e)) {
            console.warn(`live copy ${key}: refresh failed, serving the copy from ${new Date(kept.computedMs).toISOString()}: ${e}`);
            return { text: kept.text, stale: true, keep: noop };
        }
        throw e;
    }
    return { text, stale: false, keep: () => writeLive(key, text, processor) };
}
