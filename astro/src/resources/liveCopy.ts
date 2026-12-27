import { env } from 'cloudflare:workers'
import { FLAGS } from '../utils/features'
import { ProcessorError } from './processorErrors'

/**
 * 'live-shared-copy' (F5, ClaudeCowork notes/2026-12-07-api-5x-gop-readiness.md): one processed copy of a live game for
 * every viewer, kept in R2 (global and strongly consistent), instead of one per colo's edge cache. A CFB live game was
 * computed 0.83 times a minute (p90 1.9) with the edge cache alone, and 35% of those calls answered 503 busy.
 *
 * Global, not per viewer: the copy is shared, so the flag is read from FLAGS alone (an admin's ?flags= override cannot
 * reach the processor read). Off: never called, so no R2 read or write and no X-GOP-Live header (python/app.py
 * live_games_capped) -- the processor call is today's, byte for byte.
 */
const LIVE_COPY_FLAG = 'live-shared-copy';
export const liveCopyOn = (): boolean => FLAGS[LIVE_COPY_FLAG] === 'on';

/** ESPN calls the game in progress (state 'in': halftime and a mid-game delay too), so it is read through the shared copy */
export const isLiveGame = (comp: any): boolean => comp?.status?.type?.state === 'in';

/** the oldest copy ever served (computed ten minutes ago): past it, a viewer whose refresh failed or who waits on another's
 * gets the processor's 503 page, as with no copy */
const LIVE_STALE_MAX_MS = 10 * 60 * 1000;
const R2_WAIT_MS = 2000;
const within = <T,>(p: Promise<T>, what: string): Promise<T> => Promise.race([p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`live copy ${what} took over ${R2_WAIT_MS} ms`)), R2_WAIT_MS))]);

/**
 * 'recent-final-copy' (ACC-2026-0458): the same shared copy for a football final in its first two days, between the live
 * copy and the one kept for good (python.ts settledKey). Global like the flag above, for the same reason. Off: never read
 * or written, and the final is computed by each colo that asks.
 */
const RECENT_FINAL_FLAG = 'recent-final-copy';
export const recentFinalCopyOn = (): boolean => FLAGS[RECENT_FINAL_FLAG] === 'on';
/** After a recent final's refresh failed: how long its old copy stands before the next try, and the hold of a page drawn from it. */
export const FINAL_RETRY_MS = 10 * 60_000;
/** under processed/live/, so the bucket's two-day rule (live-copies-2d) clears these too */
export const recentFinalKey = (league: string, gameId: string | number) => `processed/live/${league}/final-${gameId}.json.gz`;

export const liveKey = (league: string, gameId: string | number) => `processed/live/${league}/${gameId}.json.gz`;

interface Kept { text: string; etag: string; uploadedMs: number; computedMs: number; processor: string; by: string }

/** null: no copy; undefined: R2 did not answer */
async function readLive(key: string): Promise<Kept | null | undefined> {
    try {
        return await within((async () => {
            const obj = await (env as any).PRO_BUCKET?.get(key);
            if (!obj) return null;
            const text = await new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).text();
            const uploadedMs = new Date(obj.uploaded).getTime();
            const computedMs = Number(obj.customMetadata?.computed);
            return { text, etag: obj.etag, uploadedMs, computedMs: Number.isFinite(computedMs) ? computedMs : uploadedMs, processor: obj.customMetadata?.processor ?? '', by: obj.customMetadata?.by ?? obj.customMetadata?.processor ?? '' };
        })(), 'read');
    } catch (e) {
        console.warn(`live copy read failed for ${key}: ${e}`);
        return undefined; // R2 is a shortcut: a failed read processes as before
    }
}

const gzip = (text: string): Promise<ArrayBuffer> => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/**
 * Claim the refresh of a stale copy: rewrite it, only if nobody else has since (its etag). The rewrite makes it fresh for
 * every other viewer while the claimer computes, so one viewer computes and the rest serve this copy. The payload gains a
 * trailing space (JSON ignores it): R2's etag is the content's MD5, so rewriting the same bytes would keep the etag and
 * every viewer's claim would succeed. It is stamped with this deploy's processor version, so a copy from before a deploy is
 * claimed once too, not computed by every viewer (its old payload stands in for one compute); `by` keeps the version that
 * computed the payload.
 * Answers the claimed copy's etag (the claimer keeps its result only over it), false when another viewer claimed first,
 * or null when R2 failed: counted as won, the viewer computes as before and keeps its result unconditionally.
 */
async function claim(key: string, kept: Kept, processor: string): Promise<string | false | null> {
    try {
        const put: { etag: string } | null = await within<{ etag: string } | null>((env as any).PRO_BUCKET.put(key, await gzip(`${kept.text} `), {
            onlyIf: { etagMatches: kept.etag },
            customMetadata: { processor, computed: String(kept.computedMs), by: kept.by },
        }), 'claim');
        return put === null ? false : put.etag; // null: the precondition failed, another viewer claimed it first
    } catch (e) {
        console.warn(`live copy claim failed for ${key}: ${e}`);
        return null;
    }
}

/**
 * Keeps a computed payload, stamped `computed` with when it is written. `over`, the etag of the copy this viewer
 * claimed: kept only over that copy, or, when a later claim has rewritten it since (a claim keeps the claimed copy's
 * `computed`), over whatever copy is there now if that one is older than this compute: a slow refresh never replaces a
 * newer one, and a claim alone never throws one away. `over` null (no copy was claimed): the same check, on whatever
 * copy is there.
 */
async function writeLive(key: string, text: string, processor: string, over: string | null, startedMs: number): Promise<void> {
    try {
        await within((async () => {
            const bucket = (env as any).PRO_BUCKET;
            const body = await gzip(text);
            const put = (etag: string | null) => bucket.put(key, body, {
                ...(etag ? { onlyIf: { etagMatches: etag } } : {}),
                customMetadata: { processor, computed: String(Date.now()) },
            });
            if (over !== null && await put(over) !== null) return;
            const now = await bucket.head(key);
            // shortcut: no copy at all (a first view, or a claim R2 failed) is put plainly, so two first viewers can still
            // race in the head-to-put gap; a create-only put (If-None-Match) would close it, unverified on the binding
            if (!now) await put(null);
            else if (!(Number(now.customMetadata?.computed) >= startedMs)) await put(now.etag);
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
    /** an old copy, computed over two TTLs ago (its refreshes are failing) */
    stale: boolean;
    /** Age at the time of service, distinct from the next refresh interval. */
    copyAgeMs?: number;
    copyReason?: 'within-ttl' | 'refresh-in-flight' | 'refresh-failed';
    refreshStatus?: number;
    /** keeps a freshly computed payload as the shared copy: call it once the payload has parsed (a no-op otherwise) */
    keep: () => Promise<void>;
}

/**
 * A live game's processor payload through the shared copy. Fresh (younger than `ttlSeconds`, the game page's live TTL,
 * from this processor version): served, no processor call. Stale: one viewer claims the refresh (any copy, however old,
 * so a burst on a game whose refreshes have been failing still makes one processor call) and computes, the others serve
 * the copy meanwhile. When the refresh fails passing (the box's live cap refused it, a busy or unreachable processor)
 * the copy is served instead, and the claim holds the next try off for a TTL. A failure that is not passing stands for
 * the viewer who claimed; the others serve the claimed copy for that TTL. No path serves a copy computed
 * LIVE_STALE_MAX_MS ago or more (a 503 instead, as with no copy), and every path marks one computed over two TTLs ago
 * `stale` (one TTL plus a compute is a normal refresh in flight). A computed payload is kept only through `keep`, once
 * the caller has parsed it.
 * shortcut: a game with no copy yet (its first live view) is computed by every concurrent viewer once; a create-only
 * claim would cover it, if the minute after kickoff ever shows up in the request log.
 * `final`: the game is a final in its first two days. Its copy has its own key, is served however old it is (nothing
 * older than two days is there), and is `stale` once it is over a TTL old or another processor version computed it, so
 * a page drawn from it while its refresh runs, or after one failed, is not held until the game settles. The claim on such
 * a copy holds the next try off for FINAL_RETRY_MS, not a whole TTL.
 * `validateCopy` throws on a copy that must not be served, and may answer a shorter TTL, in seconds, for the one it read.
 */
export async function sharedLiveCopy(league: string, gameId: string | number, ttlSeconds: number, processor: string,
    compute: (shared: boolean) => Promise<string>, validateCopy?: (text: string) => number | void, final = false): Promise<LiveRead> {
    const key = final ? recentFinalKey(league, gameId) : liveKey(league, gameId);
    const maxAgeMs = final ? Infinity : LIVE_STALE_MAX_MS;
    const agedFinal = (k: Kept) => final && (Date.now() - k.computedMs > ttlSeconds * 1000 || k.by !== processor);
    const found = await readLive(key);
    // R2 down: the caller's plain read (its edge entry, `shared` false), nothing kept
    if (found === undefined) return { text: await compute(false), stale: false, keep: async () => {} };
    let kept = found;
    if (kept && validateCopy) {
        try {
            ttlSeconds = Math.min(ttlSeconds, validateCopy(kept.text) ?? ttlSeconds);
        } catch {
            // Never claim or serve an invalid copy. Replace only that version, after
            // a successful compute. Deleting by key could race a concurrent repair.
            kept = null;
        }
    }
    const now = Date.now();
    const noop = async () => {};
    // ages are taken when served: a fallback comes after a compute that may have run for a while
    const served = (k: Kept, copyReason: LiveRead['copyReason'], refreshStatus?: number): LiveRead => {
        const now = Date.now();
        if (now - k.computedMs >= maxAgeMs) throw new ProcessorError(503, `live copy of ${key} is over ten minutes old, its refresh failing or in flight`);
        return { text: k.text, copyReason, refreshStatus, copyAgeMs: Math.max(0, now - k.computedMs), stale: final ? copyReason === 'refresh-failed' || agedFinal(k) : now - k.computedMs > 2 * ttlSeconds * 1000, keep: noop };
    };
    if (kept !== null && kept.processor === processor && now - kept.uploadedMs < (agedFinal(kept) ? FINAL_RETRY_MS : ttlSeconds * 1000)) return served(kept, 'within-ttl');
    const claimed = kept !== null ? await claim(key, kept, processor) : null;
    if (claimed === false) return served(kept!, 'refresh-in-flight');
    let text: string;
    try {
        text = await compute(true);
    } catch (e) {
        if (kept !== null && passing(e) && Date.now() - kept.computedMs < maxAgeMs) {
            console.warn(`live copy ${key}: refresh failed, serving the copy from ${new Date(kept.computedMs).toISOString()}: ${e}`);
            const status = (e as { status?: unknown })?.status;
            return served(kept, 'refresh-failed', typeof status === 'number' ? status : undefined);
        }
        throw e;
    }
    return { text, stale: false, keep: () => writeLive(key, text, processor, kept === null ? found?.etag ?? null : claimed, now) };
}

/**
 * The shared copy as it is, for a page that shows several live games (routes/gameWatch.ts): no claim, no processor call.
 * null: none yet, one too old to show, R2 not answering, or the flag off.
 */
export async function peekLiveCopy(league: string, gameId: string | number): Promise<string | null> {
    const kept = liveCopyOn() ? await readLive(liveKey(league, gameId)) : null;
    return kept && Date.now() - kept.computedMs < LIVE_STALE_MAX_MS ? kept.text : null;
}
