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
/** follows one subscription may hold at once */
export const MAX_FOLLOWS = 25;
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

/** a kickoff the page sent: epoch milliseconds within a year of now, else none */
export function parseKickoff(v: unknown, now: number): number | null {
    return typeof v === 'number' && Number.isFinite(v) && Math.abs(v - now) < 366 * 86_400_000 ? Math.round(v) : null;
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
    competitions?: {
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

export interface PushRunDeps {
    kv: PushKv;
    keys: PushKeys;
    subject: string;
    now: number;
    /** ESPN's summary header for a game, or null when it could not be read */
    status: (league: PushLeague, game: string) => Promise<PushStatusHeader | null>;
    /** the POST to a push service */
    post: (endpoint: string, init: RequestInit) => Promise<Response>;
    maxGames?: number;
    maxSends?: number;
    maxListPages?: number;
    /** no game is started past this long into the pass, so a slow ESPN never runs one pass into the next */
    budgetMs?: number;
    clock?: () => number;
}

export interface PushRunResult { follows: number; games: number; checked: number; sent: number; dropped: number; failed: number; truncated: boolean }

interface Watch { key: string; sub: string; league: PushLeague; game: string; meta: WatchMeta }

export function parseWatch(name: string, metadata: unknown): Watch | null {
    const m = name.startsWith(WATCH_PREFIX) ? name.slice(WATCH_PREFIX.length).split(':') : [];
    const meta = metadata as WatchMeta | undefined;
    if (m.length !== 3 || !/^[0-9a-f]{32}$/.test(m[0]) || !isPushLeague(m[1]) || !isGameId(m[2])) return null;
    if (!meta || typeof meta.e !== 'string' || !pushEndpointAllowed(meta.e) || !decodeExact(meta.p, 65, true) || !decodeExact(meta.a, 16)) return null;
    return { key: name, sub: m[0], league: m[1], game: m[2], meta };
}

/** a game's follows are checked from 10 minutes before its earliest kickoff on (no kickoff: always) */
const CHECK_LEAD_MS = 10 * 60_000;

/**
 * One pass: read every follow, ask ESPN about each game that has kicked off, and push the final to its followers.
 * A follow is deleted once its push is accepted, or when its subscription is gone (404/410) or refused (400/403/413);
 * a busy or failing push service keeps it for the next pass. Each game's sent subscriptions are kept for two days
 * (`push:done:<league>:<game>`), so a follow KV's list still shows after its delete is not pushed twice.
 */
export async function runPushAlerts(deps: PushRunDeps): Promise<PushRunResult> {
    const { kv, now } = deps;
    const maxGames = deps.maxGames ?? 20, maxSends = deps.maxSends ?? 100, maxPages = deps.maxListPages ?? 5;
    const clock = deps.clock ?? Date.now, started = clock(), budgetMs = deps.budgetMs ?? 60_000;
    const watches: Watch[] = [];
    let cursor: string | undefined, pages = 0, truncated = false, malformed = 0;
    do {
        const page = await kv.list({ prefix: WATCH_PREFIX, cursor });
        for (const k of page.keys) {
            const w = parseWatch(k.name, k.metadata);
            if (w) watches.push(w);
            else { malformed++; await kv.delete(k.name); }
        }
        cursor = page.list_complete ? undefined : page.cursor;
        truncated = !!cursor && ++pages >= maxPages;
    } while (cursor && !truncated);

    const byGame = new Map<string, Watch[]>();
    for (const w of watches) {
        const id = `${w.league}:${w.game}`;
        byGame.set(id, [...(byGame.get(id) ?? []), w]);
    }
    const kickoff = (ws: Watch[]) => Math.min(...ws.map((w) => w.meta.k ?? 0));
    const due = [...byGame.values()].filter((ws) => kickoff(ws) <= now + CHECK_LEAD_MS)
        .sort((a, b) => kickoff(a) - kickoff(b)).slice(0, maxGames);

    const result: PushRunResult = { follows: watches.length, games: byGame.size, checked: 0, sent: 0, dropped: malformed, failed: 0, truncated };
    const goneSubs = new Set<string>();
    const vapid = new Map<string, Promise<string>>();
    const authFor = (endpoint: string) => {
        const aud = new URL(endpoint).origin;
        if (!vapid.has(aud)) vapid.set(aud, vapidAuthorization(endpoint, deps.keys, deps.subject, Math.floor(now / 1000)));
        return vapid.get(aud)!;
    };
    const deleted = new Set<string>();
    const drop = async (w: Watch) => { await kv.delete(w.key); deleted.add(w.key); result.dropped++; };
    let attempts = 0;

    for (const ws of due) {
        if (clock() - started > budgetMs) { result.truncated = true; break; }
        const { league, game } = ws[0];
        const header = await deps.status(league, game).catch(() => null);
        if (!header) continue;
        result.checked++;
        const outcome = gameOutcome(header, league, game);
        if (outcome.kind === 'pending') continue;
        if (outcome.kind === 'gone') { for (const w of ws) await drop(w); continue; }

        const doneKey = `${DONE_PREFIX}${league}:${game}`;
        const done = new Set(((await kv.get(doneKey, 'json').catch(() => null)) as string[] | null) ?? []);
        const body = enc.encode(JSON.stringify(outcome.alert));
        for (const w of ws) {
            if (done.has(w.sub)) { await kv.delete(w.key); deleted.add(w.key); continue; }  // pushed on an earlier pass: a stale listing
            if (goneSubs.has(w.sub)) { await drop(w); continue; }
            if (attempts++ >= maxSends) break;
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
                        Topic: `${league}final${game}`,
                    },
                    body: await encryptPayload(body, b64urlToBytes(w.meta.p), b64urlToBytes(w.meta.a)),
                });
            } catch { res = null; }
            if (res && res.status >= 200 && res.status < 300) {
                result.sent++;
                done.add(w.sub);
                // the record first: a pass cut short after this never pushes the same final twice
                await kv.put(doneKey, JSON.stringify([...done]), { expirationTtl: 2 * 86400 });
                await kv.delete(w.key);
                deleted.add(w.key);
            } else if (res && (res.status === 404 || res.status === 410)) {
                goneSubs.add(w.sub);
                await drop(w);
            } else if (res && [400, 403, 413].includes(res.status)) {
                await drop(w);
            } else {
                result.failed++;
            }
        }
    }
    // a subscription the push service said is gone: its other follows too
    for (const w of watches) if (goneSubs.has(w.sub) && !deleted.has(w.key)) await drop(w);
    return result;
}

export function pushRunLog(r: PushRunResult): string | null {
    if (!r.follows && !r.dropped) return null;
    return `push alerts: ${r.follows} follows on ${r.games} games, ${r.checked} checked, ${r.sent} sent, ${r.dropped} dropped, ${r.failed} failed${r.truncated ? ' (list cut short)' : ''}`;
}
