/**
 * 'web-push' (NM-0385 Phase 1): a reader follows a football game from its header and gets one push when it goes final.
 *
 * Off until the owner acts, in three separate steps:
 * - the flag ('web-push', and 'pwa' beside it: the push arrives through public/sw.js) decides who sees the bell;
 * - the VAPID key pair (secrets VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY) must be set, or no bell renders, /api/push
 *   answers 503 and the cron sends nothing;
 * - WEB_PUSH_SEND = "1" is the go-live switch: until it is set the cron sends nothing, even to a stored follow.
 *
 * Standard Web Push with nothing but WebCrypto: the payload is encrypted per subscription (RFC 8291, aes128gcm) and
 * each request is signed with the VAPID key (RFC 8292). A follow is one KV key in ESPN_API_CACHE,
 * `push:watch:<subscription id>:<league>:<game id>`, whose metadata carries the subscription, so the cron reads every
 * follow with list calls alone. Nothing here logs an endpoint: it is a capability URL.
 */

const enc = new TextEncoder();
/** bytes backed by a plain ArrayBuffer, which is what WebCrypto and fetch take */
export type Bytes = Uint8Array<ArrayBuffer>;

/** The leagues whose game pages carry the bell (GameHeader.astro is the football header). */
export const PUSH_LEAGUES = ['cfb', 'nfl'] as const;
export type PushLeague = (typeof PUSH_LEAGUES)[number];

export const WATCH_PREFIX = 'push:watch:';
const DONE_PREFIX = 'push:done:';
/** a game whose kickoff ESPN moved since it was followed: `push:kick:<league>:<game>`, the new kickoff in its metadata */
const KICK_PREFIX = 'push:kick:';
/** follows one subscription may hold at once */
export const MAX_FOLLOWS = 25;
/** A game can be followed from this long before kickoff: a follow lives at most two weeks, two days past kickoff. */
export const FOLLOW_LEAD_MS = 12 * 86400_000;
/** KV metadata is capped at 1,024 bytes serialized; an endpoint plus keys this long is refused at follow time */
export const MAX_METADATA_BYTES = 900;
/** a push that waits longer than this on the push service is dropped there: a final from yesterday is not news */
export const PUSH_TTL_S = 6 * 3600;

/** The push services a subscription may point at; anything else is refused, so the cron never posts to another host. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];

// ---- bytes ----

export function b64urlToBytes(s: string): Bytes {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function bytesToB64url(bytes: Bytes): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Bytes[]): Bytes {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** a base64url string that decodes to exactly `length` bytes (and, for a P-256 public key, starts 0x04), else null */
function decodeExact(s: unknown, length: number, uncompressedPoint = false): Bytes | null {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
    try {
        const b = b64urlToBytes(s);
        if (b.length !== length || (uncompressedPoint && b[0] !== 4)) return null;
        return b;
    } catch { return null; }
}

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
    const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** a P-256 private key from its 32-byte scalar and its 65-byte public point */
export function importP256Private(d: Bytes, pub: Bytes, algorithm: 'ECDH' | 'ECDSA'): Promise<CryptoKey> {
    const jwk = { kty: 'EC', crv: 'P-256', d: bytesToB64url(d), x: bytesToB64url(pub.slice(1, 33)), y: bytesToB64url(pub.slice(33, 65)), ext: true };
    return crypto.subtle.importKey('jwk', jwk, { name: algorithm, namedCurve: 'P-256' }, true, algorithm === 'ECDH' ? ['deriveBits'] : ['sign']);
}

// ---- keys and settings ----

export interface PushKeys { publicKey: string; privateKey: Bytes; publicBytes: Bytes }

/** The VAPID pair, or null when either secret is missing or malformed: then push is off everywhere. */
export function pushKeys(publicKey: unknown, privateKey: unknown): PushKeys | null {
    const publicBytes = decodeExact(publicKey, 65, true);
    const privateBytes = decodeExact(privateKey, 32);
    return publicBytes && privateBytes ? { publicKey: publicKey as string, privateKey: privateBytes, publicBytes } : null;
}

/** The cron sends only with the flags not off, the key pair set and the owner's go-live switch on. */
export function pushSendingOn(flags: Record<string, string>, env: { VAPID_PUBLIC_KEY?: unknown; VAPID_PRIVATE_KEY?: unknown; WEB_PUSH_SEND?: unknown }): boolean {
    return flags['web-push'] !== 'off' && flags['pwa'] !== 'off' && env.WEB_PUSH_SEND === '1'
        && pushKeys(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY) !== null;
}

/** RFC 8292's `sub`: a contact the push services can reach. A URL by default, so no address lives in code. */
export function vapidSubject(raw: unknown): string {
    return typeof raw === 'string' && /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(raw) ? raw : 'https://gameonpaper.com';
}

// ---- subscriptions ----

export interface Subscription { endpoint: string; p256dh: string; auth: string }

/** A browser's PushSubscription JSON, checked: an https endpoint on a known push service and keys of the right size. */
export function parseSubscription(raw: unknown): Subscription | null {
    const s = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
    if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 600) return null;
    if (!pushEndpointAllowed(s.endpoint)) return null;
    if (!decodeExact(s.keys?.p256dh, 65, true) || !decodeExact(s.keys?.auth, 16)) return null;
    return { endpoint: s.endpoint, p256dh: s.keys!.p256dh as string, auth: s.keys!.auth as string };
}

export function pushEndpointAllowed(endpoint: string): boolean {
    let url: URL;
    try { url = new URL(endpoint); } catch { return false; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    return PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** A short, stable id for a subscription: the first 16 bytes of its endpoint's SHA-256, in hex. */
export async function subscriptionId(endpoint: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(endpoint)));
    return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isPushLeague(v: unknown): v is PushLeague {
    return typeof v === 'string' && (PUSH_LEAGUES as readonly string[]).includes(v);
}

export function isGameId(v: unknown): v is string {
    return typeof v === 'string' && /^\d{6,12}$/.test(v);
}

export const watchKey = (sub: string, league: PushLeague, game: string) => `${WATCH_PREFIX}${sub}:${league}:${game}`;

/** What a follow's KV metadata holds: the subscription, and the kickoff the cron waits for before it asks ESPN. */
export interface WatchMeta { e: string; p: string; a: string; k?: number }

export function watchMeta(sub: Subscription, kickoff: number | null): WatchMeta | null {
    const meta: WatchMeta = { e: sub.endpoint, p: sub.p256dh, a: sub.auth, ...(kickoff ? { k: kickoff } : {}) };
    return enc.encode(JSON.stringify(meta)).length <= MAX_METADATA_BYTES ? meta : null;
}

/** A follow lasts until two days after kickoff (a day at least, two weeks at most); the cron deletes it once sent. */
export function watchTtlS(kickoff: number | null, now: number): number {
    const untilKickoff = kickoff ? Math.max(0, (kickoff - now) / 1000) : 0;
    return Math.round(Math.min(14 * 86400, Math.max(86400, untilKickoff + 2 * 86400)));
}

const EASTERN = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });

/** Noon Eastern on the Eastern calendar day of `t`, daylight time or not (a TBD kickoff's placeholder is midnight Eastern). */
export function noonEastern(t: number): number {
    const part = (at: number, type: string) => Number(EASTERN.formatToParts(at).find((p) => p.type === type)?.value);
    const guess = Date.UTC(part(t, 'year'), part(t, 'month') - 1, part(t, 'day'), 17);  // noon EST
    return guess - (part(guess, 'hour') - 12) * 3600_000;  // an hour earlier in daylight time
}

/** The kickoff ESPN has now, in epoch milliseconds (a TBD one as noon Eastern of its day), or null without a date. */
export function kickoffOf(header: PushStatusHeader | null | undefined): number | null {
    const comp = header?.competitions?.[0];
    const t = Date.parse(comp?.date ?? '');
    if (!Number.isFinite(t)) return null;
    // ESPN's game header carries it at the top (the scoreboard, on the competition)
    return (header?.timeValid ?? comp?.timeValid) === false ? noonEastern(t) : t;
}

/**
 * Whether ESPN's header shows a game worth following (scheduled or in play), and its kickoff in epoch milliseconds.
 * The kickoff comes from ESPN, never the page, so the cron's schedule cannot be steered by a follow.
 */
export function followable(header: PushStatusHeader | null | undefined): { kickoff: number } | null {
    const state = header?.competitions?.[0]?.status?.type?.state;
    const kickoff = kickoffOf(header);
    return (state === 'pre' || state === 'in') && kickoff !== null ? { kickoff } : null;
}

/** The newest play's wall-clock time in ESPN's football summary (`drives`), or null where ESPN has none (most college games). */
export function lastPlayAt(summary: unknown): number | null {
    const drives = (summary as { drives?: { previous?: unknown[]; current?: unknown } } | null)?.drives;
    const list = [...(Array.isArray(drives?.previous) ? drives.previous : []), ...(drives?.current ? [drives.current] : [])];
    let last: number | null = null;
    for (const d of list) {
        const plays = (d as { plays?: unknown[] } | null)?.plays;
        for (const p of Array.isArray(plays) ? plays : []) {
            const t = Date.parse((p as { wallclock?: unknown } | null)?.wallclock as string ?? '');
            if (Number.isFinite(t) && (last === null || t > last)) last = t;
        }
    }
    return last;
}

// ---- RFC 8291: the payload, encrypted to one subscription ----

/**
 * One aes128gcm record (RFC 8188) holding `plaintext`, readable only by the browser holding the subscription's keys.
 * `salt` and `asKeys` are for the RFC's test vector; each push gets fresh ones.
 */
export async function encryptPayload(plaintext: Bytes, uaPublic: Bytes, authSecret: Bytes,
    opts: { salt?: Bytes; asKeys?: { privateKey: CryptoKey; publicKey: Bytes } } = {}): Promise<Bytes> {
    if (plaintext.length > 3000) throw new Error('push payload too large');
    const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
    let asPrivate: CryptoKey, asPublic: Bytes;
    if (opts.asKeys) {
        asPrivate = opts.asKeys.privateKey;
        asPublic = opts.asKeys.publicKey;
    } else {
        const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
        asPrivate = pair.privateKey;
        asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
    }
    const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256));
    // HKDF (RFC 5869) with SHA-256, one block each: extract is HMAC(salt, ikm), expand is HMAC(prk, info || 0x01)
    const prkKey = await hmac(authSecret, ecdh);
    const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
    const prk = await hmac(salt, ikm);
    const cek = (await hmac(prk, enc.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
    const nonce = (await hmac(prk, enc.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
    // a single, last record: the plaintext and the 0x02 delimiter, no padding
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
    const header = new Uint8Array(21);
    header.set(salt, 0);
    new DataView(header.buffer).setUint32(16, 4096);
    header[20] = asPublic.length;
    return concat(header, asPublic, cipher);
}

// ---- RFC 8292: the VAPID signature ----

/** The Authorization header for one push service: a 12-hour ES256 JWT for the endpoint's origin, and the public key. */
export async function vapidAuthorization(endpoint: string, keys: PushKeys, subject: string, nowS: number): Promise<string> {
    const b64json = (o: unknown) => bytesToB64url(enc.encode(JSON.stringify(o)));
    const unsigned = `${b64json({ typ: 'JWT', alg: 'ES256' })}.${b64json({ aud: new URL(endpoint).origin, exp: nowS + 12 * 3600, sub: subject })}`;
    const signer = await importP256Private(keys.privateKey, keys.publicBytes, 'ECDSA');
    // WebCrypto's ECDSA signature is already JOSE's r || s
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, enc.encode(unsigned)));
    return `vapid t=${unsigned}.${bytesToB64url(sig)}, k=${keys.publicKey}`;
}

// ---- the alert ----

/** The slice of ESPN's summary header the alert reads. */
export interface PushStatusHeader {
    /** false while ESPN has the day but not the time (a TBD kickoff): the competition's `date` is then a placeholder */
    timeValid?: boolean;
    competitions?: {
        date?: string;
        timeValid?: boolean;
        status?: { type?: { state?: string; completed?: boolean; name?: string } };
        competitors?: { homeAway?: string; score?: string; team?: { shortDisplayName?: string; displayName?: string; location?: string } }[];
    }[];
}

export interface PushAlert { title: string; body: string; url: string; tag: string }

export type GameOutcome = { kind: 'final'; alert: PushAlert } | { kind: 'gone' } | { kind: 'pending' };

/** ESPN's statuses for a game that will not finish under this id */
const GONE_STATUSES = new Set(['STATUS_CANCELED', 'STATUS_ABANDONED', 'STATUS_FORFEIT']);

export function gameOutcome(header: PushStatusHeader | null | undefined, league: PushLeague, game: string): GameOutcome {
    const comp = header?.competitions?.[0];
    const type = comp?.status?.type;
    if (type?.name && GONE_STATUSES.has(type.name)) return { kind: 'gone' };
    if (type?.state !== 'post' || type.completed !== true) return { kind: 'pending' };
    const side = (s: string) => comp?.competitors?.find((c) => c.homeAway === s);
    const away = side('away'), home = side('home');
    const name = (c: typeof away) => c?.team?.shortDisplayName || c?.team?.location || c?.team?.displayName || '';
    const score = (c: typeof away) => (/^\d+$/.test(c?.score ?? '') ? Number(c!.score) : NaN);
    if (!away || !home || !name(away) || !name(home) || !Number.isFinite(score(away)) || !Number.isFinite(score(home))) return { kind: 'pending' };
    // the winner first, as a score alert reads; a tie keeps the page's away-home order
    const [first, second] = score(home) > score(away) ? [home, away] : [away, home];
    const path = league === 'cfb' ? `/game/${game}` : `/${league}/game/${game}`;
    return {
        kind: 'final',
        alert: {
            title: `Final: ${name(first)} ${score(first)}, ${name(second)} ${score(second)}`,
            body: 'Tap for the box score, win probability and every play.',
            url: path,
            tag: `final-${league}-${game}`,
        },
    };
}

// ---- the cron ----

/** The KV calls the cron makes (ESPN_API_CACHE). */
export interface PushKv {
    list(opts: { prefix: string; cursor?: string; limit?: number }): Promise<{ keys: { name: string; metadata?: unknown }[]; list_complete: boolean; cursor?: string }>;
    get(key: string, type: 'json'): Promise<unknown>;
    put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
    delete(key: string): Promise<void>;
}

/** What the cron reads about one game: ESPN's summary header, and when its last play was (null where ESPN has no wall clock). */
export interface PushGame { header: PushStatusHeader; lastPlayAt: number | null }

export interface PushRunDeps {
    kv: PushKv;
    keys: PushKeys;
    subject: string;
    now: number;
    /** ESPN's summary for a game, or null when it could not be read */
    status: (league: PushLeague, game: string) => Promise<PushGame | null>;
    /** the POST to a push service */
    post: (endpoint: string, init: RequestInit) => Promise<Response>;
    maxGames?: number;
    maxSends?: number;
    maxListPages?: number;
    /** KV operations in one pass, at most: the cron minute's tasks share the invocation's 1,000 */
    maxKvOps?: number;
    /** nothing new (an ESPN read, a send) is started past this long into the pass, so one pass never runs into the next */
    budgetMs?: number;
    /**
     * Also ask ESPN about games kicking off in the next 72 hours (after the due ones, inside maxGames), so a game moved
     * earlier is rewritten before its final; the Worker sets it on the first pass of each hour.
     */
    refreshAhead?: boolean;
    clock?: () => number;
}

export interface PushRunResult {
    follows: number; games: number; checked: number; sent: number; dropped: number; failed: number; stale: number;
    moved: number; kvErrors: number; truncated: boolean;
}

export const EMPTY_PUSH_RUN: PushRunResult = {
    follows: 0, games: 0, checked: 0, sent: 0, dropped: 0, failed: 0, stale: 0, moved: 0, kvErrors: 0, truncated: false,
};

interface Watch { key: string; sub: string; league: PushLeague; game: string; meta: WatchMeta }

export function parseWatch(name: string, metadata: unknown): Watch | null {
    const m = name.startsWith(WATCH_PREFIX) ? name.slice(WATCH_PREFIX.length).split(':') : [];
    const meta = metadata as WatchMeta | undefined;
    if (m.length !== 3 || !/^[0-9a-f]{32}$/.test(m[0]) || !isPushLeague(m[1]) || !isGameId(m[2])) return null;
    if (!meta || typeof meta.e !== 'string' || !pushEndpointAllowed(meta.e) || !decodeExact(meta.p, 65, true) || !decodeExact(meta.a, 16)) return null;
    return { key: name, sub: m[0], league: m[1], game: m[2], meta };
}

/** No football game ends sooner than this after kickoff: ESPN is not asked about a game before then. */
export const FIRST_CHECK_AFTER_KICKOFF_MS = 150 * 60_000;
/** A final whose last play is this old is old news (a cron outage, or follows made before go-live): dropped unsent. */
export const STALE_AFTER_LAST_PLAY_MS = 90 * 60_000;
/** Without a last-play time, a final found this long after kickoff is old news. */
export const STALE_AFTER_KICKOFF_MS = 6 * 3600_000;
/** A game still not final this long after kickoff (postponed or stuck, with no new date) is given up on. */
export const GIVE_UP_AFTER_KICKOFF_MS = 10 * 3600_000;
/** Slots a pass keeps for the look ahead when due games would fill it. */
const AHEAD_SLOTS = 5;
/** How far ahead the hourly refresh looks for kickoffs ESPN may have moved earlier. */
export const REFRESH_AHEAD_MS = 72 * 3600_000;
/** A last play earlier than this after kickoff is not the end of a game (a wall clock ESPN filled for early plays only). */
const MIN_GAME_MS = 2 * 3600_000;
/** A kickoff ESPN moved by more than this (a flex, a TBD set) is recorded for the game. */
const KICKOFF_MOVED_MS = 5 * 60_000;
/** malformed follows deleted in one pass, at most */
const MAX_CLEANUP = 50;
const STATUS_CONCURRENCY = 5;

/**
 * One pass: read every follow, ask ESPN about each game far enough past kickoff to be over, and push the final to its
 * followers.
 * - The kickoff is ESPN's current one, read each pass: a game flexed or given its time since the follow is judged by
 *   the new one, which a per-game record (`push:kick:`) keeps for the passes after.
 * - A follow is deleted once its push is accepted, or when its subscription is gone (404/410), refused (400/403/413)
 *   or unusable (its keys do not encrypt); a busy or failing push service keeps it for the next pass.
 * - Each game's sent subscriptions are recorded once per pass in `push:done:<league>:<game>` (two days), so a follow a
 *   stale KV list still shows is not pushed twice. Passes are two minutes apart, so the record's one write a pass stays
 *   under KV's one write a second to a key. A pass cut short between a send and that write can repeat the push on the
 *   next pass; the notification's tag (the game) makes the repeat replace the first.
 * - A failed KV read, write or list is counted and skipped (a failed list ends the pass with what it read). KV operations are capped per pass
 *   (`maxKvOps`; a game's done record may go one past it); a follow left undeleted expires on its own two days after
 *   kickoff.
 */
export async function runPushAlerts(deps: PushRunDeps): Promise<PushRunResult> {
    const { kv, now } = deps;
    const maxGames = deps.maxGames ?? 40, maxSends = deps.maxSends ?? 100, maxPages = deps.maxListPages ?? 5;
    const maxOps = deps.maxKvOps ?? 300;
    const clock = deps.clock ?? Date.now, started = clock(), budgetMs = deps.budgetMs ?? 60_000;
    const overBudget = () => clock() - started > budgetMs;
    const result: PushRunResult = { ...EMPTY_PUSH_RUN };
    let ops = 0;
    const spend = () => {
        if (ops >= maxOps) { result.truncated = true; return false; }
        ops++;
        return true;
    };
    /** one counted KV write or delete; false when the budget is spent or KV failed */
    const quietly = async (op: () => Promise<unknown>) => {
        if (!spend()) return false;
        try { await op(); return true; } catch { result.kvErrors++; return false; }
    };

    const watches: Watch[] = [];
    let cursor: string | undefined, pages = 0, cleaned = 0;
    do {
        if (!spend()) break;
        let page: Awaited<ReturnType<PushKv['list']>>;
        // a failed list ends the pass with what it read: counted, never a failed task
        try { page = await kv.list({ prefix: WATCH_PREFIX, cursor }); } catch { result.kvErrors++; result.truncated = true; break; }
        for (const k of page.keys) {
            const w = parseWatch(k.name, k.metadata);
            if (w) watches.push(w);
            else if (cleaned < MAX_CLEANUP) { cleaned++; if (await quietly(() => kv.delete(k.name))) result.dropped++; }
        }
        cursor = page.list_complete ? undefined : page.cursor;
        if (cursor && ++pages >= maxPages) result.truncated = true;
    } while (cursor && !result.truncated);
    result.follows = watches.length;

    // the kickoffs ESPN moved (a flex, a postponement, a TBD set), one record a game: the follows themselves are never
    // rewritten, so an unfollow can't be undone by a pass that read the follow before it
    const moved = new Map<string, number>();
    for (let kc: string | undefined, kp = 0; kp < 2 && spend(); kp++) {
        let page: Awaited<ReturnType<PushKv['list']>>;
        try { page = await kv.list({ prefix: KICK_PREFIX, cursor: kc }); } catch { result.kvErrors++; break; }
        for (const k of page.keys) {
            const at = (k.metadata as { k?: unknown } | undefined)?.k;
            if (typeof at === 'number' && Number.isFinite(at)) moved.set(k.name.slice(KICK_PREFIX.length), at);
        }
        if (page.list_complete) break;
        kc = page.cursor;
    }

    const byGame = new Map<string, Watch[]>();
    for (const w of watches) {
        const id = `${w.league}:${w.game}`;
        byGame.set(id, [...(byGame.get(id) ?? []), w]);
    }
    result.games = byGame.size;
    const stored = (ws: Watch[]) => moved.get(`${ws[0].league}:${ws[0].game}`) ?? Math.min(...ws.map((w) => w.meta.k ?? 0));
    let due = [...byGame.values()].filter((ws) => stored(ws) + FIRST_CHECK_AFTER_KICKOFF_MS <= now)
        .sort((a, b) => stored(a) - stored(b));
    if (due.length > maxGames) {
        // more due games than a pass reads: start each two-minute pass further along, so games still in play (or ESPN
        // failing for some) can't hold every slot
        result.truncated = true;
        const offset = (Math.floor(now / 120_000) * maxGames) % due.length;
        due = [...due.slice(offset), ...due.slice(0, offset)];
    }
    // the hourly look ahead: a game flexed earlier, or a TBD set for the day before, would otherwise be read only after
    // its old kickoff, its final by then old news
    const ahead = deps.refreshAhead
        ? [...byGame.values()].filter((ws) => stored(ws) + FIRST_CHECK_AFTER_KICKOFF_MS > now && stored(ws) <= now + REFRESH_AHEAD_MS)
            .sort((a, b) => stored(a) - stored(b))
        : [];

    // ESPN first, a few at a time, inside the budget
    const games = new Map<Watch[], PushGame>();
    // the look ahead keeps a few slots even on a day with more due games than a pass reads, each hourly pass taking the
    // next few when more kick off within the window
    const aheadRoom = Math.min(ahead.length, Math.max(maxGames - due.length, Math.min(AHEAD_SLOTS, maxGames)));
    const aheadStart = ahead.length > aheadRoom ? (Math.floor(now / 3600_000) * aheadRoom) % ahead.length : 0;
    const aheadPick = [...ahead.slice(aheadStart), ...ahead.slice(0, aheadStart)].slice(0, aheadRoom);
    const queue = [...due.slice(0, maxGames - aheadRoom), ...aheadPick];
    await Promise.all(Array.from({ length: STATUS_CONCURRENCY }, async () => {
        for (let ws = queue.shift(); ws; ws = queue.shift()) {
            if (overBudget()) { result.truncated = true; return; }
            const game = await deps.status(ws[0].league, ws[0].game).catch(() => null);
            if (!game?.header) continue;
            result.checked++;
            games.set(ws, game);
        }
    }));

    const goneSubs = new Set<string>();
    const deleted = new Set<string>();
    const remove = async (w: Watch, counted: boolean) => {
        if (await quietly(() => kv.delete(w.key))) { deleted.add(w.key); if (counted) result.dropped++; return true; }
        return false;
    };
    const vapid = new Map<string, Promise<string>>();
    const authFor = (endpoint: string) => {
        const aud = new URL(endpoint).origin;
        if (!vapid.has(aud)) vapid.set(aud, vapidAuthorization(endpoint, deps.keys, deps.subject, Math.floor(now / 1000)));
        return vapid.get(aud)!;
    };
    let attempts = 0;

    games: for (const [ws, game] of games) {
        const { league, game: id } = ws[0];
        const outcome = gameOutcome(game.header, league, id);
        const kickoff = kickoffOf(game.header) ?? stored(ws);
        if (outcome.kind === 'gone') { for (const w of ws) await remove(w, true); continue; }
        if (outcome.kind === 'pending') {
            if (now - kickoff > GIVE_UP_AFTER_KICKOFF_MS) { for (const w of ws) if (await remove(w, false)) result.stale++; continue; }
            // flexed, postponed to a new date, or a TBD given its time: the game's record carries the new kickoff from now
            // on. A follow keeps its own expiry (two days after the kickoff it was made for), so a game moved later than
            // that loses it.
            if (Math.abs(kickoff - stored(ws)) > KICKOFF_MOVED_MS) {
                const at = kickoff;
                if (await quietly(() => kv.put(`${KICK_PREFIX}${league}:${id}`, '1', { metadata: { k: at }, expirationTtl: watchTtlS(at, now) }))) result.moved++;
            }
            continue;
        }
        // a last play too soon after kickoff to end a game is not trusted: the kickoff rule decides instead
        const ended = game.lastPlayAt !== null && game.lastPlayAt >= kickoff + MIN_GAME_MS ? game.lastPlayAt : null;
        const old = ended !== null ? now - ended > STALE_AFTER_LAST_PLAY_MS : now - kickoff > STALE_AFTER_KICKOFF_MS;
        if (old) { for (const w of ws) if (await remove(w, false)) result.stale++; continue; }

        const doneKey = `${DONE_PREFIX}${league}:${id}`;
        if (!spend()) break;
        let done: Set<string>;
        try { done = new Set(((await kv.get(doneKey, 'json')) as string[] | null) ?? []); } catch { result.kvErrors++; continue; }
        const before = done.size;
        const body = enc.encode(JSON.stringify(outcome.alert));
        // each pass starts further along a game's followers, so ones a push service keeps refusing with a retryable
        // answer can't take every send ahead of followers not yet tried
        const start = ws.length > 1 ? (Math.floor(now / 120_000) * maxSends) % ws.length : 0;
        const order = start ? [...ws.slice(start), ...ws.slice(0, start)] : ws;
        try {
            for (const w of order) {
                if (done.has(w.sub)) { await remove(w, false); continue; }  // pushed on an earlier pass: a stale listing
                if (goneSubs.has(w.sub)) { await remove(w, true); continue; }
                // a send costs one KV operation after it (the delete), and the done record one at the end
                if (attempts >= maxSends || overBudget() || ops + 2 > maxOps) { result.truncated = true; break games; }
                attempts++;
                let payload: Bytes;
                try { payload = await encryptPayload(body, b64urlToBytes(w.meta.p), b64urlToBytes(w.meta.a)); } catch { await remove(w, true); continue; }
                let res: Response | null = null;
                try {
                    res = await deps.post(w.meta.e, {
                        method: 'POST',
                        headers: {
                            Authorization: await authFor(w.meta.e),
                            'Content-Encoding': 'aes128gcm',
                            'Content-Type': 'application/octet-stream',
                            TTL: String(PUSH_TTL_S),
                            Urgency: 'normal',
                            // a push service keeps one undelivered message per topic: a repeat replaces, never adds
                            Topic: `${league}final${id}`,
                        },
                        body: payload,
                    });
                } catch { res = null; }
                if (res && res.status >= 200 && res.status < 300) {
                    result.sent++;
                    done.add(w.sub);
                    await remove(w, false);
                } else if (res && (res.status === 404 || res.status === 410)) {
                    goneSubs.add(w.sub);
                    await remove(w, true);
                } else if (res && [400, 403, 413].includes(res.status)) {
                    await remove(w, true);
                } else {
                    result.failed++;
                }
            }
        } finally {
            if (done.size > before) {
                // the record is written even past the budget (the send loop kept room for it): without it a stale listing
                // could push these again
                ops++;
                try { await kv.put(doneKey, JSON.stringify([...done]), { expirationTtl: 2 * 86400 }); } catch { result.kvErrors++; }
            }
        }
    }
    // a subscription the push service said is gone: its other follows this pass read too
    for (const w of watches) if (goneSubs.has(w.sub) && !deleted.has(w.key)) { if (!(await remove(w, true)) && ops >= maxOps) break; }
    return result;
}

/** The pair signs what its public key verifies: a mismatch (a rotation half done) would get every push refused. */
export async function keysMatch(keys: PushKeys): Promise<boolean> {
    try {
        const signer = await importP256Private(keys.privateKey, keys.publicBytes, 'ECDSA');
        const verifier = await crypto.subtle.importKey('raw', keys.publicBytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const probe = enc.encode('gameonpaper web-push key check');
        const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, probe);
        return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, sig, probe);
    } catch { return false; }
}

const matched = new Map<string, Promise<boolean>>();
/** keysMatch, once per isolate for a given pair (the game header asks on every render of an unfinished game) */
export function keysMatchCached(keys: PushKeys): Promise<boolean> {
    const id = `${keys.publicKey}:${bytesToB64url(keys.privateKey)}`;
    if (!matched.has(id)) {
        if (matched.size > 4) matched.clear();
        matched.set(id, keysMatch(keys));
    }
    return matched.get(id)!;
}

/** A browser key WebCrypto accepts as a P-256 point (the size check alone passes a point off the curve). */
export async function uaKeyUsable(p256dh: string): Promise<boolean> {
    try {
        await crypto.subtle.importKey('raw', b64urlToBytes(p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
        return true;
    } catch { return false; }
}

export function pushRunLog(r: PushRunResult): string | null {
    if (!r.follows && !r.dropped && !r.kvErrors) return null;
    return `push alerts: ${r.follows} follows on ${r.games} games, ${r.checked} checked, ${r.sent} sent, ${r.dropped} dropped, `
        + `${r.stale} stale, ${r.moved} moved, ${r.failed} failed${r.kvErrors ? `, ${r.kvErrors} KV errors` : ''}${r.truncated ? ' (cut short)' : ''}`;
}
