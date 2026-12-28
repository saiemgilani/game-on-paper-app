import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { URLSearchParams } from 'node:url';
import { LEAGUES, type League, type SdvSource, leagueSource } from '../../utils/league';
import { safeCachePut } from '../../utils/misc';
import { gopStorage, wrappedFetch } from '../../utils/telemetry';
import { type IngestStamps, purgeTarget } from '../../utils/pagePurge';
import { decodePlayer, decodePlayerPage, decodeTable, InvalidPayload, isRecord, SDVRequestError, type Row, type TableCheck, type TableBody } from './response';

// the API base is per league: LEAGUES[league].sdvApiBase
const SDV_AUTH_TOKEN = getSecret("SDV_AUTH_TOKEN")

async function generateSDVCacheKey(fullKey: string): Promise<string> {
    const bufferText = new TextEncoder().encode(fullKey);
    const myDigest = await crypto.subtle.digest('SHA-256', bufferText);

    const hexString = [...new Uint8Array(myDigest)]
      .map(b => b.toString(16).padStart(2, '0'))
      .join('')
    return hexString;
}

// `GET /v1/meta` (sdv-db #85) answers when each table's data last changed:
// `datasets["cfb.team_summaries"] = "<ISO time>"`, stamped by the loader only
// after the new rows commit. That stamp goes into the table's cache key, so
// the first read after an ingest misses instead of serving pre-ingest numbers
// for the rest of a multi-day TTL; entries under an old stamp are never read
// again and expire on their own TTL. A table meta doesn't list (qa, most player
// routes; see PLAYER_ROUTE_TABLES) or a failed meta read keeps the unversioned key -- the behaviour
// before this. Meta is held in memory per isolate and shared through KV, both
// for SDV_META_TTL: one small Data API call per colo per 5 minutes, never one
// per request. A new ingest therefore shows within ~10 minutes (both windows).
const SDV_META_URL = new URL('meta', LEAGUES.cfb.sdvApiBase).toString();
const SDV_META_KEY = 'sdv-meta:datasets';
const SDV_META_TTL = 60 * 5;
// Single-flight: the in-flight read is shared, so a burst on a fresh isolate makes one
// meta call, not one per request. Sharing a promise across requests is safe under
// `handle_cross_request_promise_resolution` (default since compatibility_date
// 2024-10-14; ours is later). fetchSDVDatasets never rejects: a failure resolves to
// null, which holds for the window, then retries -- no per-request retry storm on a down API.
let sdvMeta: { at: number, datasets: Promise<Record<string, string> | null> } | undefined;
export const SDV_META_TIMEOUT_MS = 5_000;

/** The wait before the one retry of a read the Data API shed. An API process over its in-flight cap (or holding a request
 *  queued too long) refuses it at once with 503 + Retry-After: 1, before auth or the meter (sdv-db admission control, #358),
 *  so one retry a second later usually lands; without it the section renders empty (or a strict page fails) for that
 *  render. */
export const SDV_RETRY_503_MS = 1_000;
/** Up to this much more, at random, so the reads one overload shed do not all come back in the same instant. */
export const SDV_RETRY_JITTER_MS = 500;
/** The least of the caller's timeout the retry itself must still have after the wait (a read answers in ~0.1 s). */
export const SDV_RETRY_MIN_LEFT_MS = 500;

/** A Data API fetch, tried once more after SDV_RETRY_503_MS (plus jitter) when the API shed it: a 503 with Retry-After: 1
 *  (sdv-db admission control, admission.py RETRY_AFTER_S), whether it was refused at once (over the in-flight cap) or
 *  late (it queued up to SDV_API_MAX_QUEUE_MS, or a busy process ran the check late: owner 2026-12-15, ACC-2026-0122
 *  [86]). `deadline` (epoch ms) is the caller's timeout: no retry unless the wait plus SDV_RETRY_MIN_LEFT_MS still fits
 *  inside it (the first try's AbortSignal covers the retry too). Any other failure is returned as it is: a 503 with a
 *  longer Retry-After (a query or lock timeout, a full pool) already did its work; a 429 is the account's own limit;
 *  other 5xx are not shed load. */
async function fetchSDV(url: string, init: RequestInit, deadline = Infinity): Promise<Response> {
    const res = await wrappedFetch(url, init);
    if (res.status !== 503 || res.headers.get('retry-after') !== '1') return res;
    const wait = SDV_RETRY_503_MS + Math.floor(Math.random() * SDV_RETRY_JITTER_MS);
    if (Date.now() + wait + SDV_RETRY_MIN_LEFT_MS > deadline) return res;
    await res.body?.cancel().catch(() => {});  // best effort: an errored body must not skip the retry
    console.warn(`SDV API shed the read (503), retrying once in ${wait} ms: ${url}`)
    await new Promise((resolve) => setTimeout(resolve, wait));
    return wrappedFetch(url, init);
}

// `fresh` skips the shared KV copy (a pinned read's post-fetch check; see requestSDV).
async function fetchSDVDatasets(fresh = false): Promise<Record<string, string> | null> {
    try {
        const cached = fresh ? null : await env.SDV_API_CACHE.get(SDV_META_KEY, "json");
        if (cached) return cached as Record<string, string>;
        // every Data API read awaits this first (and the isolate memoises the promise), so a
        // stalled /v1/meta must give up rather than hold every read behind it
        const req = await fetchSDV(SDV_META_URL, { headers: { "Authorization": `Bearer ${SDV_AUTH_TOKEN}` }, signal: AbortSignal.timeout(SDV_META_TIMEOUT_MS) }, Date.now() + SDV_META_TIMEOUT_MS);
        if (!req.ok) throw new Error(`status ${req.status}`);
        const body: unknown = await req.json();
        const datasets = isRecord(body) ? body.datasets : null;
        if (!isRecord(datasets)) throw new Error('no datasets in the response');
        await safeCachePut(env.SDV_API_CACHE, SDV_META_KEY, JSON.stringify(datasets), SDV_META_TTL);
        return datasets as Record<string, string>;
    } catch (e) {
        console.warn(`SDV meta unavailable, cache keys stay unversioned: ${e}`);
        return null;
    }
}

/** When `<league>.<table>` last ingested, per /v1/meta; undefined when meta does not say.
 *  Exported for the "Last updated" stamps (utils/freshness.ts): the stamp a page shows is
 *  the one that keys its rows, so the rows are never older than the stamp. Never rejects.
 *  `fresh` asks /v1/meta itself, past the isolate's and KV's copies: the re-pin after a
 *  pinned read saw a newer ingest (TrendsRoute), which those copies may not show yet. */
export async function sdvIngestStamp(league: League, table: string, fresh = false): Promise<string | undefined> {
    return ingestStamp(LEAGUES[league].sdvSchema, table, fresh);
}

/** The page purge cron's next target across the football tables (utils/pagePurge.ts),
 *  from /v1/meta read past the cached copies. Only cfb and nfl: the purged tags are the
 *  football summary pages', and the basketball leagues' pages carry their own league tag
 *  and a 6 h TTL, so their ingests must not clear the football pages. */
export async function sdvPurgeTarget(purgedFor: IngestStamps, now: number): Promise<IngestStamps | undefined> {
    return purgeTarget(await fetchSDVDatasets(true), [LEAGUES.cfb.sdvSchema, LEAGUES.nfl.sdvSchema], purgedFor, now);
}

/** When `<schema>.<table>` last ingested, per /v1/meta; see sdvIngestStamp. Exported for tables outside the leagues' own schemas. */
export async function ingestStamp(schema: string, table: string, fresh = false): Promise<string | undefined> {
    if (fresh) return (await fetchSDVDatasets(true))?.[`${schema}.${table}`];
    if (!sdvMeta || Date.now() - sdvMeta.at >= SDV_META_TTL * 1000) {
        sdvMeta = { at: Date.now(), datasets: fetchSDVDatasets() };
    }
    return (await sdvMeta.datasets)?.[`${schema}.${table}`];
}

/**
 * One stamped render's pin (utils/freshness.ts): every read in the render is keyed by
 * `version`, the ingest stamp the page will show, and any read that cannot confirm its rows
 * belong to that stamp clears `held`, so the render drops its stamp (the rows still render).
 */
export interface SdvPin {
    version: string; held: boolean;
    /** The /v1/meta table `version` is the stamp of, when it is not the endpoint itself (a sub-route such as
     *  `team_summaries/percentiles` has no meta entry; it moves with `team_summaries`). */
    table?: string;
}
export const sdvPin = (version: string | undefined): SdvPin | undefined => version ? { version, held: true } : undefined;

/** The SDV_API_CACHE entry for a Data API 404: `{ [SDV_NOT_FOUND]: <the 404 body> }`. */
const SDV_NOT_FOUND = '__sdv_404';
/** How long a 404 is cached: a day under an ingest-stamped key (the next ingest changes the key, so a row that appears
 *  is seen at once); under the unversioned key the caller's TTL, from KV's 60 s minimum to an hour (an hour when the
 *  TTL depends on the content). /v1/meta has no entry for a player route, and a game page links a player before his
 *  rows are ingested, so a longer hold would keep a real player's page a 404 that long after his ingest; the routes in
 *  PLAYER_ROUTE_TABLES are keyed by the tables they read instead, so theirs get the day, unless sdv-db answered from its
 *  own 15-minute miss cache (X-SDV-Cache: hit), which can predate the ingest the key names and is of unknown age: that
 *  one is kept only KV's minute (`served`; rare, since GoP's own KV answers repeats). A ladder's empty cohort is kept
 *  half an hour (`cohort`). 30% of a week's Data API calls were 404s that repeat, missing player ids above all
 *  (ClaudeCowork data/2026-12-06-capacity-abuse/gop-api.md). */
const SDV_404_TTL = { stamped: 60 * 60 * 24, unversioned: 60 * 60, served: 60, cohort: 30 * 60, kvMin: 60 };
/** Only an id lookup's 404 is cached: sdv-db's player routes say "no cfb player with ESPN id 9" (or "no cfb rows / games
 *  / plays for ESPN id 9 ..."). Every other 404 is left alone, so a route or table GoP reads before sdv-db serves it
 *  (FastAPI's "Not Found", "unknown table cfb.x", "unknown schema"), a league-config 404, and a proxy's non-JSON page
 *  all work again as soon as sdv-db does. A ladder's empty cohort is cached half an hour (cohortEmpty). */
function rowMissing(body: string): boolean {
    return /\bESPN id \d+\b/.test(notFoundDetail(body) ?? '');
}
function notFoundDetail(body: string): string | undefined {
    try {
        const detail = JSON.parse(body)?.detail;
        return typeof detail === 'string' ? detail : undefined;
    } catch {
        return undefined;
    }
}
/** A percentile ladder's empty cohort ("no cfb player-games for {...}", "only 12 ... player-games for {...}", "no cfb
 *  split with >= 30 player-seasons for {...}"), cached half an hour. sdv-db already keeps an empty ladder up to an hour
 *  per process, so a cohort that fills shows at most half an hour later than uncached (the page falls back to the wider
 *  cohort meanwhile). Uncached, every player page asked again and sdv-db charged each one as a season scan (sdv-db
 *  docs/api-tiers.md): 22k CFB ladder 404s in 8 days to 2026-12-12. */
function cohortEmpty(endpoint: string, body: string): boolean {
    return /^players\/(?:games|splits)\/percentiles$/.test(endpoint)
        && /\bplayer-(?:games|seasons) for \{/.test(notFoundDetail(body) ?? '');
}
/** The /v1/meta tables a player route reads (sdv-db player_routes.py), for a route with no meta entry of its own:
 *  seasons the season tables, splits with a `season` the play-by-play (without one it also reads the per-game and
 *  season tables, so it is left unversioned), the one-call page every table its identity and rows come from (so a new
 *  player's 404 is dropped by the ingest that brings him), and for NFL also the ESPN-to-gsis crosswalk they resolve the
 *  id through (players, then rosters). A key stamped with all of them moves when any one ingests. The identity route, the game
 *  log and the ladders keep the unversioned key: they read more tables, 404 far less, or (the ladders) would recompute
 *  a season scan at every ingest. */
const PLAYER_ROUTE_TABLES: [RegExp, string[] | ((schema: string) => string[]), ((q?: URLSearchParams) => boolean)?][] = [
    [/^players\/[^/]+\/page$/, (schema) => ['passing', 'rushing', 'receiving', 'pbp',
        ...(schema === LEAGUES.nfl.sdvSchema ? ['player_stats'] : ['rosters', 'player_box'])]],
    [/^players\/[^/]+\/seasons$/, ['passing', 'rushing', 'receiving']],
    [/^players\/[^/]+\/splits$/, ['pbp'], (q) => !!q?.get('season')],
];
const NFL_ID_TABLES = ['players', 'rosters'];
/** The ingest stamp a read is keyed by: its own table's, or every table a player route reads (undefined, so the key
 *  stays unversioned, when meta lacks any of them). */
export async function endpointStamp(schema: string, endpoint: string, query?: URLSearchParams): Promise<string | undefined> {
    const reads = PLAYER_ROUTE_TABLES.find(([r, , applies]) => r.test(endpoint) && (applies?.(query) ?? true))?.[1];
    const route = typeof reads === 'function' ? reads(schema) : reads;
    const tables = route && schema === LEAGUES.nfl.sdvSchema ? [...route, ...NFL_ID_TABLES] : route;
    if (!tables) return ingestStamp(schema, endpoint);
    const stamps = await Promise.all(tables.map((t) => ingestStamp(schema, t)));
    return stamps.every(Boolean) ? stamps.join('|') : undefined;
}

/**
 * A Plus render (middleware.ts sets the request's `payloadMemo`) is never served from Workers Caching, so each one would
 * re-read every table it shows from SDV_API_CACHE: one KV read per table per view, where a cached anonymous view costs
 * none. Its reads go through this per-isolate copy of what SDV_API_CACHE answered instead, under the same hashed,
 * ingest-stamped key. Data, never HTML, and never per viewer: the rows are the same for everyone, and the gate still
 * decides per request what renders. Held at most PAYLOAD_MEMO_MS and at most half the read's own TTL past the KV read
 * (a live 60 s read: 30 s), bounded in characters; each caller parses its own copy, so no render shares mutable rows.
 * Every other render reads KV exactly as before. Only KV hits are copied: a miss's live read is stored in KV as before.
 */
const PAYLOAD_MEMO_MS = 60_000;
// a few MB of a 128 MB isolate even at two bytes a character
export const PAYLOAD_MEMO_MAX_CHARS = 2_000_000;
const payloadMemo = new Map<string, { from: number; until: number; raw: string }>();
// entries at most, so many small bodies cannot outgrow the character cap's intent through keys and map overhead
export const PAYLOAD_MEMO_MAX_ENTRIES = 2_000;
let payloadMemoChars = 0;

function dropPayload(key: string): void {
    const hit = payloadMemo.get(key);
    if (!hit) return;
    payloadMemoChars -= hit.raw.length;
    payloadMemo.delete(key);
}

/** For tests: a fresh isolate's empty copy. */
export function clearPayloadMemo(): void {
    payloadMemo.clear();
    payloadMemoChars = 0;
}
/** For tests: what the copy holds now. */
export const payloadMemoStats = () => ({ entries: payloadMemo.size, chars: payloadMemoChars });

type CacheTTL<T> = number | ((content: T) => number);
interface RequestOptions<T> {
    source: SdvSource;
    query?: URLSearchParams;
    cacheTTL: CacheTTL<T>;
    /** Used instead of `cacheTTL` when the key names an ingest stamp: the next ingest reads a new key. */
    stampedTTL?: number;
    timeoutMs?: number;
    pin?: SdvPin;
}

type Decoder<T> = (value: unknown, endpoint: string) => T;

function parseJSON(raw: string, endpoint: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        throw new InvalidPayload(endpoint, 'invalid JSON in the response');
    }
}

async function readSDVCache<T>(cacheKey: string, cacheTTL: CacheTTL<T>, endpoint: string, decode: Decoder<T>): Promise<T | null> {
    const cached = (value: unknown, remember?: (ttl: number) => void) => {
        if (isRecord(value) && typeof value[SDV_NOT_FOUND] === 'string') {
            remember?.(SDV_404_TTL.kvMin);
            throw new SDVRequestError(404, endpoint, value[SDV_NOT_FOUND]);
        }
        // Older Workers could store responses before validating them.
        const result = decode(value, endpoint);
        remember?.(typeof cacheTTL === 'function' ? cacheTTL(result) : cacheTTL);
        return result;
    };
    if (gopStorage.getStore()?.payloadMemo !== true) {
        const value = await env.SDV_API_CACHE.get(cacheKey, 'json');
        return value === null ? null : cached(value);
    }
    const now = Date.now();
    const hit = payloadMemo.get(cacheKey);
    if (hit && hit.until > now) return cached(parseJSON(hit.raw, endpoint));
    dropPayload(cacheKey);
    const raw = await env.SDV_API_CACHE.get(cacheKey);
    if (raw === null) return null;
    return cached(parseJSON(raw, endpoint), ttl => rememberPayload(cacheKey, raw, now, ttl));
}

function rememberPayload(cacheKey: string, raw: string, now: number, ttlS: number): void {
    const hold = Math.min(PAYLOAD_MEMO_MS, ttlS * 500);
    // a read that started later already landed: keep it
    if (hold > 0 && raw.length <= PAYLOAD_MEMO_MAX_CHARS / 4 && (payloadMemo.get(cacheKey)?.from ?? -Infinity) <= now) {
        dropPayload(cacheKey);  // a parallel render may have copied it meanwhile
        payloadMemo.set(cacheKey, { from: now, until: now + hold, raw });
        payloadMemoChars += raw.length;
        // expired entries (an old ingest stamp's, say) and then the oldest (insertion order) until the copy fits again
        for (const [k, v] of payloadMemo) {
            if (v.until > now && payloadMemoChars <= PAYLOAD_MEMO_MAX_CHARS && payloadMemo.size <= PAYLOAD_MEMO_MAX_ENTRIES) break;  // insertion order: the rest are newer
            dropPayload(k);
        }
    }
}

async function requestSDV<T>(endpoint: string, options: RequestOptions<T>, decode: Decoder<T>): Promise<T> {
    const { source, query, timeoutMs, pin } = options;
    const endpointURL = query?.size ? `${endpoint}?${query}` : endpoint;
    try {
        if (!SDV_AUTH_TOKEN) throw new Error('SDV_AUTH_TOKEN not set, can not fire request');
        // Preserve CFB's historical keys and namespace the other leagues.
        const key = source.namespace ? `${source.namespace}/${endpointURL}` : endpointURL;
        const stamp = pin?.version ?? await endpointStamp(source.schema, endpoint, query);
        const cacheTTL = stamp && options.stampedTTL ? options.stampedTTL : options.cacheTTL;
        const cacheKey = await generateSDVCacheKey(stamp ? `${key}#${stamp}` : key);
        try {
            const cached = await readSDVCache(cacheKey, cacheTTL, endpointURL, decode);
            if (cached !== null) return cached;
        } catch (error) {
            // KV's JSON mode can throw SyntaxError before the decoder runs.
            // Retry the same query live. Only a validated response can replace the old entry.
            if (!(error instanceof InvalidPayload || error instanceof SyntaxError)) throw error;
            dropPayload(cacheKey);
        }

        const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
        const config: RequestInit = {
            headers: { Authorization: `Bearer ${SDV_AUTH_TOKEN}` },
            ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        };
        const req = await fetchSDV(`${source.apiBase}/${endpointURL}`, config, deadline);
        const contentRaw: string = await req.text();
        if (!req.ok) {
            // Not under a pin: its key is the render's stamp, which a 404 from a newer ingest can't vouch for.
            const cohort = cohortEmpty(endpoint, contentRaw);
            if (req.status === 404 && !pin && (rowMissing(contentRaw) || cohort)) {
                const ttl = cohort ? SDV_404_TTL.cohort
                    : req.headers.get('x-sdv-cache') === 'hit' ? SDV_404_TTL.served
                    : stamp ? SDV_404_TTL.stamped
                    : typeof cacheTTL === 'number' ? Math.min(SDV_404_TTL.unversioned, Math.max(SDV_404_TTL.kvMin, cacheTTL))
                    : SDV_404_TTL.unversioned;
                await safeCachePut(env.SDV_API_CACHE, cacheKey, JSON.stringify({ [SDV_NOT_FOUND]: contentRaw.slice(0, 300) }), ttl)
            }
            throw new SDVRequestError(req.status, endpointURL, contentRaw);
        }

        const content = parseJSON(contentRaw, endpointURL);
        const result = decode(content, endpointURL);
        // A concurrent ingest may have advanced the table. Serve the rows but
        // never store them under an unconfirmed stamp.
        if (pin && (await fetchSDVDatasets(true))?.[`${source.schema}.${pin.table ?? endpoint}`] !== pin.version) {
            pin.held = false;
            console.warn(`SDV pinned read could not confirm its stamp, not cached: ${endpointURL}`);
        } else {
            const ttl = typeof cacheTTL === 'function' ? cacheTTL(result) : cacheTTL;
            // 0: the caller keeps the rows elsewhere (nbaGames.ts retrieveNbaGameRows); KV refuses a TTL under a minute
            if (ttl > 0) await safeCachePut(env.SDV_API_CACHE, cacheKey, contentRaw, ttl);
        }
        return result;
    } catch (error) {
        if (pin) pin.held = false;
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            throw new SDVRequestError(504, endpointURL, `timed out after ${timeoutMs}ms`);
        }
        throw error;
    }
}

type TableOptions<T> = RequestOptions<TableBody<T>> & { checkTable?: TableCheck };
export type TableResult<T> =
    | { kind: 'rows'; body: TableBody<T> }
    | { kind: 'empty'; body: TableBody<T> }
    | { kind: 'invalid'; error: InvalidPayload }
    | { kind: 'failure'; error: unknown };

/** Use when absence and a failed read lead to different business decisions. */
export async function readTable<T>(endpoint: string, options: TableOptions<T>): Promise<TableResult<T>> {
    try {
        const body = await requestSDV(endpoint, options, (value, url) => decodeTable<T>(value, url, options.checkTable));
        return body.data.length ? { kind: 'rows', body } : { kind: 'empty', body };
    } catch (error) {
        return error instanceof InvalidPayload ? { kind: 'invalid', error } : { kind: 'failure', error };
    }
}

/** Compatibility policy for existing readers. Strict callers see HTTP and decoding failures. */
export async function requestTable<T = Row>(endpoint: string, options: TableOptions<T> & { strict?: boolean }): Promise<TableBody<T>> {
    const result = await readTable<T>(endpoint, options);
    if (result.kind === 'rows' || result.kind === 'empty') return result.body;
    if (!(result.error instanceof SDVRequestError && result.error.status === 404)) {
        // Error messages can contain the entire upstream body. Keep strict callers'
        // original error for handling, but omit bodies, query strings and IDs from logs.
        const table = /^[a-z][a-z0-9_]*$/i.test(endpoint) ? endpoint : 'custom route';
        const reason = result.kind === 'invalid' ? 'invalid payload'
            : result.error instanceof SDVRequestError ? `HTTP ${result.error.status}` : 'request failed';
        console.error(`ERROR while loading data from SDV API endpoint (${table}): ${reason}`);
    }
    if (options.strict) throw result.error;
    return { data: [] };
}

export function requestPlayerIdentity(endpoint: string, options: RequestOptions<Row>) {
    return requestSDV(endpoint, options, decodePlayer);
}

export function requestPlayerPage(endpoint: string, options: RequestOptions<ReturnType<typeof decodePlayerPage>>) {
    return requestSDV(endpoint, options, decodePlayerPage);
}

/**
 * Rows of one Data API table for a league: `{ data: [...] }` on a good day; on a bad one
 * `[]` by default (the historical callers' contract), or the error itself with `strict`
 * (the player-keyed pages, which must tell an outage from an empty table).
 */
export async function retrieveRowsFrom<T>(source: SdvSource, table: string, query: Record<string, string> | URLSearchParams, cacheTTL: CacheTTL<TableBody<T>>, strict = false, timeoutMs?: number, checkTable?: TableCheck, pin?: SdvPin): Promise<T[]> {
    const content = await requestTable<T>(table, { source, query: new URLSearchParams(query), cacheTTL, strict, timeoutMs, checkTable, pin });
    return content.data;
}
export async function retrieveRows<T>(league: League, table: string, query: Record<string, string>, cacheTTL: CacheTTL<TableBody<T>>, strict = false, checkTable?: TableCheck, timeoutMs?: number): Promise<T[]> {
    return retrieveRowsFrom<T>(leagueSource(league), table, query, cacheTTL, strict, timeoutMs, checkTable);
}

/**
 * A hand-written route's whole answer (`{ count, data, ... }`), where the rows alone would drop what the route adds beside
 * them (the game finder's totals and counts). Strict: a failed read, or a body without a `data` array, throws.
 */
export async function retrieveBodyFrom<T extends { data: unknown[] }>(source: SdvSource, endpoint: string, query: Record<string, string>, cacheTTL: number, timeoutMs?: number): Promise<T> {
    const content = await requestTable<T['data'][number]>(endpoint, { source, query: new URLSearchParams(query), cacheTTL, strict: true, timeoutMs });
    return content as T;
}

/** sdv-db's GraphQL route (specs/2026-12-12-sdv-graphql-api-design.md), one endpoint for every league: `POST /v1/graphql`. */
const SDV_GRAPHQL_URL = new URL('graphql', LEAGUES.cfb.sdvApiBase).toString();
/** The last good answer is kept this long under a key with no ingest stamp, for the renders the API cannot answer. */
const SDV_GRAPHQL_LAST_TTL = 60 * 60 * 24 * 7;

export interface GraphQLOptions<T> {
    /** The /v1/meta tables the document reads (`cfb.player_seasons_wide`): the entry is keyed by all their ingest stamps. */
    tables: [schema: string, table: string][];
    cacheTTL: number;
    timeoutMs?: number;
    /** Checks `data` and returns it typed; throws InvalidPayload. */
    decode: Decoder<T>;
}
/** `stale`: the API did not answer and this is the last good answer, up to a week old. */
export interface GraphQLResult<T> { data: T; stale: boolean }

/** Object keys sorted at every level, so two requests for the same variables share one entry. */
function canonicalJSON(value: unknown): string {
    return JSON.stringify(value, (_key, v) => isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v);
}

/** `data` of a GraphQL answer. The API answers 200 with `errors` when part of a document failed: never a usable answer. */
function graphQLData(value: unknown, endpoint: string): unknown {
    if (!isRecord(value) || value.errors !== undefined || !isRecord(value.data)) {
        throw new InvalidPayload(endpoint, 'the GraphQL answer has errors or no data');
    }
    return value.data;
}

/**
 * One GraphQL read: a fixed document (named, so the API's log says which: `/v1/graphql#<operation>`) and validated
 * variables. Same contract as the REST reads: SDV_API_CACHE by document, variables and ingest stamps, one retry of a read
 * the API shed, InvalidPayload never cached. On top, the last good answer: when the API is busy, slow or down, a query
 * someone already ran is answered with it (`stale: true`) instead of an error. A refused document (400) always throws.
 */
export async function requestSDVGraphQL<T>(document: string, variables: Record<string, unknown>, options: GraphQLOptions<T>): Promise<GraphQLResult<T>> {
    const { tables, cacheTTL, timeoutMs, decode } = options;
    const endpoint = `graphql#${/^\s*query\s+(\w+)/.exec(document)?.[1] ?? 'anonymous'}`;
    if (!SDV_AUTH_TOKEN) throw new Error('SDV_AUTH_TOKEN not set, can not fire request');
    const decodeBody: Decoder<T> = (value, at) => decode(graphQLData(value, at), at);
    const body = JSON.stringify({ query: document, variables });
    const key = `gql:${await generateSDVCacheKey(document)}:${canonicalJSON(variables)}`;
    const stamps = await Promise.all(tables.map(([schema, table]) => ingestStamp(schema, table)));
    const [cacheKey, lastKey] = await Promise.all([
        generateSDVCacheKey(stamps.every(Boolean) ? `${key}#${stamps.join('|')}` : key),
        generateSDVCacheKey(`${key}#last`),
    ]);
    const read = async (at: string, ttl: number): Promise<T | null> => {
        try {
            return await readSDVCache(at, ttl, endpoint, decodeBody);
        } catch (error) {
            // an entry that cannot be used is dropped; a cache that cannot be read is a miss, and the API is asked
            if (error instanceof InvalidPayload || error instanceof SyntaxError) dropPayload(at);
            else console.warn(`SDV API ${endpoint}: the cache could not be read, asking the API: ${error}`);
            return null;
        }
    };
    const cached = await read(cacheKey, cacheTTL);
    if (cached !== null) return { data: cached, stale: false };
    try {
        const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
        const res = await fetchSDV(SDV_GRAPHQL_URL, {
            method: 'POST',
            headers: { Authorization: `Bearer ${SDV_AUTH_TOKEN}`, 'Content-Type': 'application/json' },
            body,
            ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        }, deadline);
        const raw = await res.text();
        // callers log the error: enough of the body to name the fault, not a whole error page
        if (!res.ok) throw new SDVRequestError(res.status, endpoint, raw.slice(0, 300));
        const data = decodeBody(parseJSON(raw, endpoint), endpoint);
        await Promise.all([
            safeCachePut(env.SDV_API_CACHE, cacheKey, raw, cacheTTL),
            safeCachePut(env.SDV_API_CACHE, lastKey, raw, SDV_GRAPHQL_LAST_TTL),
        ]);
        return { data, stale: false };
    } catch (error) {
        const failure = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
            ? new SDVRequestError(504, endpoint, `timed out after ${timeoutMs}ms`) : error;
        // a 4xx is this caller's own fault (a refused document or key): the last answer would hide it
        const refused = failure instanceof SDVRequestError && failure.status < 500 && failure.status !== 429;
        const last = refused ? null : await read(lastKey, SDV_GRAPHQL_LAST_TTL);
        if (last === null) throw failure;
        console.error(`SDV API ${endpoint} failed (${failure instanceof SDVRequestError ? `HTTP ${failure.status}` : 'request failed'}); served its last good answer`);
        return { data: last, stale: true };
    }
}
