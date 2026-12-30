// Game on Paper Pro: storage. Entitlements, login tokens, saved boards and saved
// filters live in the existing SESSION KV under a `pro:` prefix; the reports gop-pro
// renders live in the private `gop-pro` R2 bucket (binding PRO_BUCKET) and are only
// ever read here, server side, after the entitlement check (gop-pro docs/contract.md).
// Private Worker writes live outside `pro/`. Account write receipts are
// documented in docs/entitlement-writes.md alongside the recovery rules.
//
//   pro:ent:<email>      {tier, expires, team?, ...}  written from /admin and the Stripe webhook through
//                                                     updateEntitlement (utils/entitlements.ts; tier `plus` = Plus only)
//   plus:teams:<email>:<league>  [id...]              a Plus viewer's saved teams, one key per SAVED_TEAM_LEAGUES league (resources/plus.ts)
//   plus:players:<email>:<league>  [id...]            their starred basketball players, one key per STAR_LEAGUES league
//   plus:alerts:<email>            {follows, devices}  their followed teams and players and the browsers alerts go to
//   pro:tok:<hex>        <email>, 15-minute TTL       one magic link (spent by its R2 marker)
//   pro:board:<email>    ["<entrantKey>", ...]        "Save to my board"
//   pro:board-mbb:<email>  the same, for the men's college basketball board ('pro-mbb')
//   pro:filters:<email>  {pos?, metric?, min?}        what the portal digest matches
//   R2 quota/dl/<sha256(email)>.json  {day, n, month, pdf}   claimDownload's counter
//   R2 auth/tok/<sha256(token)>.json  {n: sha256(nonce), at}  a spent magic link (swept daily)
//   R2 auth/cool/<sha256(email)>/<minute>.json  {}           a sign-in email sent that clock minute (swept daily)
//   R2 auth/day/<sha256(email)>.json  {day, n}               that address's sign-in links today (claimLoginSend)
//   R2 auth/budget/<kind>.json  {day, n}                     today's sign-in / pricing mail (claimMailBudget)
//   R2 quota/plus/<sha256(email)>.json  {day, n}             Plus's daily CSV exports (claimExport)
//
// Outside a deployed Worker (astro dev, vitest) a missing R2 object falls back to the
// synthetic fixtures under test/fixtures/pro/, so nothing local depends on the real
// bucket or on any real PFF figure.

import { env } from 'cloudflare:workers';
import { reservationWritten, wholeObject, versionedObject } from '../utils/r2Quota';
import { sha256Hex, withEntitlementWrites, type EntitlementWrites } from './entitlementWrites';
export { sha256Hex };
import { captureException } from '@sentry/cloudflare';
import { CURRENT_YEAR } from '../utils/constants';
import { readCapped } from '../utils/feedback';
import { isFeatureEnabled } from '../utils/features';
import { PLUS_NEXT_COOKIE, plusNextCookie, plusReturnPath, signInLanding } from '../utils/plus';
import { readCookie, sessionCookie } from '../utils/preview';
import {
    activeEntitlement, activeStoredEntitlement, digestEntrants, digestText, hasPlus, mintProCookie, parseBoardFilters, isPffReportKey, proAllows, proCookieIssuedS, verifyProCookie, PRO_ANALYST_PDFS_PER_MONTH, PRO_COOKIE, PRO_COOKIE_TTL_S,
    PRO_AUTH_RETRY_S, PRO_FILES_PER_DAY, PRO_TOKEN_TTL_S, type BoardEntrant, type BoardFilters, type ProEntitlement,
    type ProViewer, type StoredEntitlement, normalizeEmail,
} from '../utils/pro';
import { featureEvent, gopStorage } from '../utils/telemetry';
import type { EntitlementRow } from '../utils/entitlements';
import { isBudgetDoc, type BudgetDoc } from '../utils/proBudget';
import { isFitIndex, isFitReport, type FitIndex, type FitReport } from '../utils/proFit';
import { isMatchTeams, isTeamMatch } from '../utils/proPortalMatch';
import type { ImpactIndex, ImpactLeague, ImpactMoves, ImpactSeason } from '../utils/proMbbImpact';
import { readBuilder, type BuilderDoc, type BuilderFile, type BuilderIndex } from '../utils/proMbbBuilder';

/** The season every Pro route reads: the site's current CFB season. */
export const PRO_SEASON = CURRENT_YEAR;
/** The basketball season under way, by its END year as gop-pro keys `pro/mbb/`: football 2026 runs beside 2026-27, 2027. */
export const PRO_MBB_SEASON = CURRENT_YEAR + 1;

// Optional secret bindings are absent from the generated Wrangler declarations.
interface MailBindings {
    MAIL_CAP_SIGNIN?: string;
    MAIL_CAP_PRICING?: string;
    RESEND_API_KEY?: string;
    PRO_EMAIL_FROM?: string;
    PRO_DIGEST_ENABLED?: string;
}
const mailBindings = (): MailBindings & typeof env => env;
const kv = (): KVNamespace => env.SESSION;
const bucket = (): R2Bucket | undefined => env.PRO_BUCKET;

/**
 * The address the request's gop_pro cookie names: signed, unexpired, and minted no earlier than the account's last
 * "sign out everywhere" (pro:since:<email>). Every reader of the cookie asks this.
 * Fails closed when KV can't answer.
 * ponytail: KV is eventually consistent, so another colo may take a signed-out cookie for up to about a minute.
 */
const sinceKey = (email: string) => `pro:since:${email}`;

/** A stored sign-out time: unix seconds, or 'bad' for a value signOutEverywhere never writes (refused, not ignored). */
function parseSince(raw: string | null): number | null | 'bad' {
    if (raw === null) return null;
    return /^\d{1,12}$/.test(raw) && Number(raw) > 0 ? Number(raw) : 'bad';
}

/** Refuse every gop_pro cookie for `email` minted before `nowS`. A key of its own, written only here, so no other
 * writer's stale read-modify-write can drop it; it lapses with the last cookie it could refuse. */
export async function signOutEverywhere(email: string, nowS = Math.floor(Date.now() / 1000)): Promise<void> {
    await kv().put(sinceKey(email), String(nowS), { expirationTtl: PRO_COOKIE_TTL_S });
    forgetKv(sinceKey(email));
}

/**
 * The Plus gates and the basketball market panels' Pro check (middleware.ts, worker.ts: plusViewer, proOddsViewer) read a
 * signed-in visitor's session and entitlement rows through this per-isolate copy, held PLUS_VIEWER_TTL_MS: once 'gop-plus'
 * (or a panel flag) is on, every signed-in basketball (game page) request asks, and a reader browsing pages asks the same
 * two keys again and again. The check still runs per request on what the copy holds. A write in this
 * isolate (updateEntitlement, deleteEntitlement, signOutEverywhere) drops its key at once; anywhere else a refund or a
 * "sign out everywhere" lapses within the TTL, on top of KV's own ~60 s edge cache. Kept small because a refund revokes
 * now (owner 2026-12-07). /pro, /account and billing keep reading KV on every request. A failed read is never held.
 */
export const PLUS_VIEWER_TTL_MS = 15_000;
/** Keys the copy holds at most; an object so a test can lower it. */
export const KV_MEMO = { max: 5_000 };
// settled values only: a KV read belongs to the request that started it, so no other request ever awaits it
const kvMemo = new Map<string, { at: number; raw: string | null }>();
// bumped by every write here: a read that started before a write must not store what the write replaced
let kvMemoEpoch = 0;
function forgetKv(key: string): void {
    kvMemo.delete(key);
    kvMemoEpoch++;
}

async function memoGet(key: string, now = Date.now()): Promise<string | null> {
    const hit = kvMemo.get(key);
    if (hit && now - hit.at < PLUS_VIEWER_TTL_MS) return hit.raw;
    const epoch = kvMemoEpoch;
    const raw = await kv().get(key);  // a rejection propagates and holds nothing
    if (epoch !== kvMemoEpoch) return raw;
    if ((kvMemo.get(key)?.at ?? -Infinity) > now) return raw;  // a read that started later already landed: keep it
    kvMemo.delete(key);  // re-inserted last, so the size cap below drops the oldest first
    kvMemo.set(key, { at: now, raw });
    if (kvMemo.size > KV_MEMO.max) kvMemo.delete(kvMemo.keys().next().value!);
    return raw;
}

/** After a write outside this file removes a viewer's rows (resources/account.ts): this isolate forgets them now. */
export function forgetPlusViewer(email: string): void {
    forgetKv(sinceKey(email));
    forgetKv(`pro:ent:${email}`);
}

/** For tests: a fresh isolate's empty copy. */
export function clearPlusViewerMemo(): void {
    kvMemo.clear();
}

/** The session behind the cookie: its address, when it was minted, and the account's last sign-out (null: none).
 * `issuedS === since` is a cookie "Sign out everywhere" minted itself, not a sign-in. `memo`: read through the Plus gates' copy. */
export async function proSession(cookieHeader: string | null, secret: string | undefined, memo = false): Promise<{ email: string; issuedS: number; since: number | null } | null> {
    const value = readCookie(cookieHeader, PRO_COOKIE);
    const email = await verifyProCookie(value, secret);
    if (!email || !value) return null;
    try {
        const since = parseSince(await (memo ? memoGet(sinceKey(email)) : kv().get(sinceKey(email))));
        const issuedS = proCookieIssuedS(value);
        // a key present but unreadable refuses (only signOutEverywhere writes it)
        if (since === 'bad') return null;
        return since === null || issuedS >= since ? { email, issuedS, since } : null;
    } catch (err) {
        // fails closed (no session) for every gate, /pro, Plus and the basketball market panels alike, but reported: an
        // outage must reach Sentry, not only a log line (a no-op until SENTRY_DSN is set)
        console.warn(`[pro] session check: KV did not answer (${(err as Error)?.name ?? 'error'})`);
        captureException(err);
        return null;
    }
}

export async function proSessionEmail(cookieHeader: string | null, secret: string | undefined): Promise<string | null> {
    return (await proSession(cookieHeader, secret))?.email ?? null;
}

export async function readEntitlement(email: string, now = Date.now()): Promise<ProEntitlement | null> {
    if (!email) return null;
    return activeEntitlement(await kv().get(`pro:ent:${email}`, 'json'), now);
}

/** The live row of any tier, Plus included ('gop-plus'): what the Plus gate and the shared sign-in read. */
export async function readStoredEntitlement(email: string, now = Date.now()): Promise<StoredEntitlement | null> {
    if (!email) return null;
    return activeStoredEntitlement(await kv().get(`pro:ent:${email}`, 'json'), now);
}

/**
 * The Plus viewer a request's gop_pro cookie names: its address and live row of any tier (Pro includes Plus), or null
 * (no cookie, a refused session, no row, a row without Plus). Both reads go through the per-isolate copy above.
 * A failed entitlement read rejects, so the caller can report it; a failed session read is no session (proSession).
 */
export async function plusViewer(cookieHeader: string | null, secret: string | undefined, now = Date.now()): Promise<(StoredEntitlement & { email: string }) | null> {
    const email = (await proSession(cookieHeader, secret, true))?.email;
    if (!email) return null;
    const raw = await memoGet(`pro:ent:${email}`, now);
    const ent = activeStoredEntitlement(raw === null ? null : JSON.parse(raw), now);
    return ent && hasPlus(ent) ? { ...ent, email } : null;
}

/** The page whose entitlement the game pages' Pro panels share (features.ts BBALL_PRO_FLAGS, NFL_PRO_FLAGS): the Pro odds board. */
const PRO_ODDS_PATH = '/pro/odds';

/**
 * The Pro viewer a request's gop_pro cookie names when its entitlement opens the odds board (the /pro gate's own check:
 * activeEntitlement, then proAllows on PRO_ODDS_PATH), or null: no cookie, a refused session, no row, or a Plus-only row.
 * The same per-isolate reads and failure rule as plusViewer.
 */
export async function proOddsViewer(cookieHeader: string | null, secret: string | undefined, now = Date.now()): Promise<ProViewer | null> {
    const email = (await proSession(cookieHeader, secret, true))?.email;
    if (!email) return null;
    const raw = await memoGet(`pro:ent:${email}`, now);
    const ent = activeEntitlement(raw === null ? null : JSON.parse(raw), now);
    return ent && proAllows(ent, PRO_ODDS_PATH) ? { ...ent, email } : null;
}

export async function deleteEntitlement(email: string): Promise<void> {
    await updateEntitlement(email, () => null);
}

/** All grants and revocations share the address guard with account moves and deletions.
 * Returning undefined preserves the row without writing it. */
export async function updateEntitlement(email: string, merge: (current: unknown) => EntitlementRow | null | undefined, writes?: EntitlementWrites): Promise<EntitlementRow | null> {
    if (!writes) return withEntitlementWrites([email], scope => updateEntitlement(email, merge, scope));
    const current = writes.read(email);
    const next = merge(current);
    if (next === undefined) return current as EntitlementRow | null;
    await writes.store(email, next);
    forgetKv(`pro:ent:${email}`);
    // a row where there was none is a new customer: its first-seen date (gop.customer_seen, written once), on the
    // request's telemetry batch. Outside a request (no collector) it is written at their first sign-in instead.
    if (next && !current) gopStorage.getStore()?.events.push({ table: 'customer_seen', row: { who: normalizeEmail(email), source: 'entitlement' } });
    return next;
}

/** A fresh magic-link token for `email`, live for PRO_TOKEN_TTL_S. */
export async function createLoginToken(email: string, next?: string | null): Promise<string> {
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    // KV refuses metadata past 1024 bytes: a longer page is left out (the sign-in lands on /plus), never a failed link
    const metadata = next && new TextEncoder().encode(JSON.stringify({ next })).length <= 1024 ? { next } : undefined;
    await kv().put(`pro:tok:${token}`, email, { expirationTtl: PRO_TOKEN_TTL_S, ...(metadata ? { metadata } : {}) });
    return token;
}

/** One sign-in email per address per clock minute, so knowing a subscriber's address is not enough to
 * flood their inbox. true = may send now (and starts the cooldown). The claim is a create-only R2 write
 * (`auth/cool/<sha256(email)>/<minute>.json`, `etagDoesNotMatch: '*'`), atomic like the token marker,
 * so parallel POSTs from many IPs still send one email; a KV get-then-put let them all through. No
 * bucket: the old KV cooldown in astro dev and vitest, and no link in production.
 * A link also takes one of the address's LOGIN_LINKS_PER_DAY and one of the day's sign-in mail budget
 * (claimMailBudget): one a minute from rotating IPs was ~1,440 a day to one subscriber, past Resend's free 100 a
 * day that billing mail shares (ClaudeCowork data/2026-12-06-capacity-abuse/gop-api.md). The trade: anyone who
 * knows a subscriber's address can spend that address's links for the day (Google sign-in still works), or the
 * day's budget for everyone; Turnstile is what stops the scripted version.
 * An R2 error (one write a second per key, past which R2 answers 429) is a refusal, never a throw: the page must
 * read the same for a subscriber as for a stranger. */
export async function claimLoginSend(email: string, now = Date.now()): Promise<boolean> {
    const b = bucket();
    if (b) {
        try {
            const sha = await sha256Hex(email);
            const path = 'auth/cool/' + sha + '/' + Math.floor(now / 60_000) + '.json';
            const receipt = await b.put(path, '{}', { onlyIf: { etagDoesNotMatch: '*' } });
            if (!receipt || !reservationWritten(receipt, path, '{}')) return false;
        } catch {
            console.warn('[pro email] sign-in cooldown unavailable, not sent');
            return false;
        }
        return await claimDailySlot(b, `auth/day/${await sha256Hex(email)}.json`, LOGIN_LINKS_PER_DAY, now) === 'taken' && await claimMailBudget('signin', now);
    }
    if (!LOCAL) return false;
    const key = `pro:cool:${email}`;
    if (await kv().get(key)) return false;
    await kv().put(key, '1', { expirationTtl: 60 });
    return true;
}

/** Sign-in links one address may get in a UTC day. */
export const LOGIN_LINKS_PER_DAY = 5;
/**
 * Daily budgets for the mail a stranger can trigger. Resend's free 100 a day also carries the flag-review notices
 * (at most 48 a day, CLAUDE.md) and payment-failed and account mail (never budgeted): 35 here leaves those ~17. The
 * Pro digest (runProDigest, one per Portal Board subscriber who has matches) is not budgeted either.
 * MAIL_CAP_SIGNIN / MAIL_CAP_PRICING override them: a whole number, 0 stops that kind of mail. Set them with
 * `wrangler secret put`, which a deploy keeps (a dashboard var is dropped by the next deploy: no keep_vars).
 * ponytail: raise both when GoP moves to a paid Resend plan.
 */
export const MAIL_BUDGETS = { signin: 30, pricing: 5 } as const;

/**
 * Take one of today's (UTC) `limit` slots in the counter at `key`. Pro's claimDownload pattern: R2
 * commits `etagMatches` / `etagDoesNotMatch: '*'` atomically, so a burst from many IPs takes no more than are left.
 * Under `auth/`, so sweepLoginMarkers drops a counter a day after its last write. 'spent' =
 * none left today; 'busy' = nobody can say (lost the race five times, an R2 error or an unreadable counter). Both are a
 * refusal: it fails closed and never throws.
 * `step` -1 gives a slot back.
 * ponytail: one key per counter, and R2 takes one write a second per key; shard the budget if sends ever near that.
 */
type SlotClaim = 'taken' | 'spent' | 'busy';
async function claimDailySlot(b: R2Bucket, key: string, limit: number, now: number, step: 1 | -1 = 1): Promise<SlotClaim> {
    const day = new Date(now).toISOString().slice(0, 10);
    for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 100 + Math.random() * 200 * attempt));  // spread the retries
        try {
            const cur = await b.get(key);
            if (cur !== null && !versionedObject(cur, key)) return 'busy';
            const q = cur ? await cur.json<{ day?: unknown; n?: unknown }>().catch(() => null) : { day, n: 0 };
            if (!q || !validCounterDay(q.day) || q.day > day || !counterValue(q.n)) return 'busy';
            const n = q.day === day ? q.n : 0;
            if (step > 0 ? n >= limit : n <= 0) return 'spent';
            const body = JSON.stringify({ day, n: n + step });
            const written = await b.put(key, body, { onlyIf: cur ? { etagMatches: cur.etag } : { etagDoesNotMatch: '*' } });
            if (written !== null) return reservationWritten(written, key, body, cur?.etag) ? 'taken' : 'busy';
        } catch {
            // Avoid logging the address digest or the upstream error text.
            console.warn('[pro email] budget read or write failed');
        }
    }
    return 'busy';
}

/** Reports a day from the public data error form ('data-error-report', routes/dataReport.ts), whatever the number of addresses. */
export const DATA_REPORTS_PER_DAY = 40;
const DATA_REPORT_COUNTER = 'auth/budget/data-report.json';
/** One of today's report slots: anything but 'taken' and nothing is posted. No bucket: as claimMailBudget. */
export async function claimDataReportSlot(now = Date.now()): Promise<SlotClaim> {
    const b = bucket();
    if (!b) return LOCAL ? 'taken' : 'busy';
    return claimDailySlot(b, DATA_REPORT_COUNTER, DATA_REPORTS_PER_DAY, now);
}
/** Give back the slot of a report Discord refused, so an outage doesn't use up the day. */
export async function releaseDataReportSlot(now = Date.now()): Promise<void> {
    const b = bucket();
    if (b) await claimDailySlot(b, DATA_REPORT_COUNTER, DATA_REPORTS_PER_DAY, now, -1);
}

/** One message from today's `kind` budget (MAIL_BUDGETS): false = spent, so don't send. No bucket: no budget locally,
 * none granted in production. */
export async function claimMailBudget(kind: keyof typeof MAIL_BUDGETS, now = Date.now()): Promise<boolean> {
    const b = bucket();
    if (!b) return LOCAL;
    const name = kind === 'signin' ? 'MAIL_CAP_SIGNIN' : 'MAIL_CAP_PRICING';
    const raw = String(mailBindings()[name] ?? '').trim();
    if (raw && !/^\d+$/.test(raw)) console.warn(`[pro email] ${name} is not a whole number, using ${MAIL_BUDGETS[kind]}`);
    const limit = /^\d+$/.test(raw) ? Number(raw) : MAIL_BUDGETS[kind];
    if (await claimDailySlot(b, `auth/budget/${kind}.json`, limit, now) === 'taken') return true;
    console.warn(`[pro email] the day's ${kind} mail budget (${limit}) is spent: not sent`);
    return false;
}

/** The live row a sign-in may open: any tier while 'gop-plus' is on (a Plus subscriber signs in here
 * too), else Pro only. The magic-link form and Google's callback both ask this. */
export async function signInEntitlement(email: string, locals: App.Locals): Promise<StoredEntitlement | null> {
    return isFeatureEnabled('gop-plus', locals) ? readStoredEntitlement(email) : readEntitlement(email);
}

/** The signed-in redirect both sign-ins end with: the gop_pro cookie for `email` and the landing.
 * 'gop-plus': a Plus-only subscriber lands on /plus (/pro would send them to /pricing), and so does
 * everyone while 'pro' is off (its pages are the 404). Off: /pro, as before.
 * 'gop-plus' also returns a reader to the page they came from: `linkNext`, the page the magic link itself carries (the
 * browser that opens it may be another one, with no cookie or an unrelated one), else `cookieHeader`'s
 * PLUS_NEXT_COOKIE (utils/plus.ts). Both checked again here. Without either, or off, the landing as before; the cookie is cleared either way. */
export async function proSignInResponse(email: string, secret: string, requestUrl: string, locals: App.Locals, issuedS?: number,
                                        cookieHeader?: string | null, linkNext?: string | null): Promise<Response> {
    const plusOn = isFeatureEnabled('gop-plus', locals);
    // with 'gop-plus' on the plan picks the landing, and a failed read fails the sign-in as it did before the count
    // (test/signinLog.test.ts: no row says they signed in). With it off the plan is read for the 'Sign In' count
    // alone: a failed read counts as free, never a failed sign-in.
    const tier = (plusOn ? await readStoredEntitlement(email) : await readStoredEntitlement(email).catch(() => null))?.tier;
    const landing = signInLanding(plusOn ? tier : undefined, isFeatureEnabled('pro', locals), plusOn);
    // read and cleared whatever the flag says; followed only while 'gop-plus' is on, so a value left from a time
    // it was on is not followed by a sign-in after it comes back
    const nextRaw = readCookie(cookieHeader ?? null, PLUS_NEXT_COOKIE);
    const res = new Response(null, {
        status: 303,
        headers: {
            Location: (plusOn ? (linkNext ? plusReturnPath(encodeURIComponent(linkNext)) : null) ?? plusReturnPath(nextRaw) : null) ?? landing,
            'Set-Cookie': sessionCookie(PRO_COOKIE, await mintProCookie(email, secret, issuedS), PRO_COOKIE_TTL_S, requestUrl),
            'Cache-Control': 'no-store',
        },
    });
    // spent either way: a stale or refused value is not tried again on the next sign-in
    if (nextRaw !== null) res.headers.append('Set-Cookie', plusNextCookie('', requestUrl, 0));
    // counted here: the sign-in is a redirect no page script sees. A POST retried inside PRO_AUTH_RETRY_S counts twice.
    featureEvent('Sign In', tier, new URL(requestUrl).pathname, new Headers(cookieHeader ? { cookie: cookieHeader } : {}));
    return res;
}

/** The sign-in surfaces' per-IP burst limit (PRO_LOGIN_RATE, wrangler.jsonc): the magic-link form's
 * POST and Google's callback share it. true = refuse with 429. Fails open, like the admin limiter:
 * a limiter outage must not lock subscribers out (the per-address mail cooldown still holds). */
export async function proLoginLimited(headers: Headers): Promise<boolean> {
    try {
        const rate = (env as unknown as { PRO_LOGIN_RATE?: RateLimit }).PRO_LOGIN_RATE;
        return !!rate && !(await rate.limit({ key: `pro-login:${headers.get('cf-connecting-ip') ?? 'unknown'}` })).success;
    } catch { return false; }
}

/** The sign-in forms carry one short field; anything past this is not one of them. */
export const PRO_FORM_MAX_BYTES = 4096;

/** How long a sign-in form's body may take to arrive: a client that opens a body and stalls gets no form. */
const PRO_FORM_DEADLINE_MS = 10_000;

/** A sign-in form's fields, or 'too-large' past PRO_FORM_MAX_BYTES (read capped, never whole), or
 * null for a body that is no form or did not arrive within PRO_FORM_DEADLINE_MS. */
export async function readSignInForm(request: Request, deadlineMs = PRO_FORM_DEADLINE_MS): Promise<FormData | 'too-large' | null> {
    if (Number(request.headers.get('content-length') ?? 0) > PRO_FORM_MAX_BYTES) return 'too-large';
    if (!request.body) return null;
    const slow = AbortSignal.timeout(deadlineMs);
    let bytes: Uint8Array<ArrayBuffer> | null;
    try { bytes = await readCapped(request.body, PRO_FORM_MAX_BYTES, slow); } catch { return null; }  // the body broke off
    if (slow.aborted) return null;
    if (!bytes) return 'too-large';
    try {
        return await new Response(bytes, { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } }).formData();
    } catch { return null; }
}

/**
 * The address a token was minted for, spending it; null when unknown, expired, or spent.
 *
 * One use, strictly: spending a token is a create-only R2 write of its marker
 * (`auth/tok/<sha256(token)>.json`, `etagDoesNotMatch: '*'`). R2 commits that atomically
 * and strongly consistently, so two POSTs anywhere in the world can't both spend it (a KV
 * get-then-delete could: KV has no compare-and-set and a delete takes up to 60 s to reach
 * other PoPs). The KV entry is left to its 15-minute TTL, so nothing works past that.
 *
 * Retry-safe: `nonce` is the `__Host-gop_pro_auth` cookie the GET gave this browser. The marker
 * keeps its hash, so the SAME browser may spend the token again within PRO_AUTH_RETRY_S
 * of the first spend (a POST whose response was lost: closed tab, dropped connection).
 * Any other browser, or the same one after the window, gets null. A GET never calls this.
 */
export async function redeemLoginToken(token: string | null | undefined, nonce: string | null | undefined,
                                       now = Date.now()): Promise<string | null> {
    return (await redeemLoginSession(token, nonce, now))?.email ?? null;
}

/** redeemLoginToken, with the time the session counts from: now for the first spend, the first spend's time for a
 * retry (so a "sign out everywhere" after that spend still refuses the cookie the retry mints, once KV agrees), and
 * the page the link carries, if any (createLoginToken's `next`). */
export async function redeemLoginSession(token: string | null | undefined, nonce: string | null | undefined,
                                         now = Date.now()): Promise<{ email: string; issuedS: number; next?: string } | null> {
    if (!token || !/^[0-9a-f]{64}$/.test(token) || !nonce || !/^[0-9a-f]{64}$/.test(nonce)) return null;
    const { value: email, metadata } = await kv().getWithMetadata<{ next?: unknown }>(`pro:tok:${token}`);
    if (!email) return null;
    const next = typeof metadata?.next === 'string' ? { next: metadata.next } : {};
    const b = bucket();
    if (!b) return LOCAL ? { email, issuedS: Math.floor(now / 1000), ...next } : null;  // no bucket outside a Worker: no one-time check locally
    const key = `auth/tok/${await sha256Hex(token)}.json`;
    const n = await sha256Hex(nonce);
    if (await b.put(key, JSON.stringify({ n, at: now }), { onlyIf: { etagDoesNotMatch: '*' } })) return { email, issuedS: Math.floor(now / 1000), ...next };
    // already spent: only the browser that spent it, and only inside the window
    const prior = (await (await b.get(key))?.json().catch(() => null)) as { n?: string; at?: number } | null;
    if (!(prior?.n === n && typeof prior.at === 'number' && now - prior.at <= PRO_AUTH_RETRY_S * 1000)) return null;
    // not past a "sign out everywhere" pressed after the link was spent (it would mint a cookie newer than it)
    const since = parseSince(await kv().get(sinceKey(email)));
    if (since === 'bad' || (since !== null && since > prior.at / 1000)) return null;
    return { email, issuedS: Math.floor(prior.at / 1000), ...next };
}

/** Delete sign-in markers older than a day: spent magic links (their tokens died after 15 minutes)
 * and send cooldowns (a minute each). */
export async function sweepLoginMarkers(now = Date.now()): Promise<number> {
    const b = bucket();
    if (!b) return 0;
    let swept = 0;
    let cursor: string | undefined;
    do {
        const page = await b.list({ prefix: 'auth/', cursor });
        const old = page.objects.filter(o => now - o.uploaded.getTime() > 86_400_000).map(o => o.key);
        if (old.length) { await b.delete(old); swept += old.length; }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return swept;
}

function validCounterDay(value: unknown): value is string {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

const counterValue = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Both account display and file claims must reject an incomplete receipt before considering rollover. */
function downloadUsage(raw: unknown, day: string) {
    const q = raw as { day?: unknown; month?: unknown; n?: unknown; pdf?: unknown } | null;
    if (!validCounterDay(q?.day) || q.month !== q.day.slice(0, 7) || !counterValue(q.n) || !counterValue(q.pdf)) throw new Error('invalid download counter');
    // A retry straddling midnight may see a newer counter. Never replace
    // that valid receipt with yesterday's usage or a corruption marker.
    if (q.day > day) return null;
    return { today: q.day === day ? q.n : 0, pdfs: q.month === day.slice(0, 7) ? q.pdf : 0 };
}

/**
 * Count one file download against the viewer's quotas; false = over quota (nothing counted).
 * Daily cap for everyone, plus Analyst's 10 PDFs a month. The counter is one R2 object per
 * viewer (`quota/dl/<sha256(email)>.json`, outside `pro/`, so isProKey never serves it and
 * gop-pro's publish never touches it), advanced with R2's conditional put: R2 commits
 * `etagMatches` / `etagDoesNotMatch: '*'` atomically, so two parallel downloads can't both
 * take the last slot. KV can't do that (no compare-and-set, and a read can be up to 60 s
 * stale at another PoP). Losing the race retries; persistent contention fails closed.
 */
export async function claimDownload(viewer: ProViewer, key: string, now = new Date()): Promise<boolean> {
    const b = bucket();
    if (!b) return LOCAL;  // no bucket outside a Worker: no quota locally, none granted in production
    const day = now.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const metered = viewer.tier === 'analyst' && key.endsWith('.pdf');
    const objKey = `quota/dl/${await sha256Hex(viewer.email)}.json`;
    for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await b.get(objKey);
        let usage: ReturnType<typeof downloadUsage> = { today: 0, pdfs: 0 };
        if (cur !== null) {
            if (!versionedObject(cur, objKey)) throw new Error('Unverified download counter');
            // an unreadable counter must not read as zero (that would reset the day and the month);
            // refuse, and replace it with a full one, so it clears itself at the next rollover
            try { usage = downloadUsage(await cur.json(), day); } catch {
                console.error('[pro quota] unreadable counter');
                await b.put(objKey, JSON.stringify({ day, n: PRO_FILES_PER_DAY, month, pdf: PRO_ANALYST_PDFS_PER_MONTH }),
                    { onlyIf: { etagMatches: cur.etag } });
                return false;
            }
        }
        if (!usage) throw new Error('Newer download counter');
        const { today: nDay, pdfs: nMonth } = usage;
        if (nDay >= PRO_FILES_PER_DAY || (metered && nMonth >= PRO_ANALYST_PDFS_PER_MONTH)) return false;
        const next = JSON.stringify({ day, n: nDay + 1, month, pdf: nMonth + (metered ? 1 : 0) });
        const put = await b.put(objKey, next, { onlyIf: cur ? { etagMatches: cur.etag } : { etagDoesNotMatch: '*' } });
        // Null alone means a competing update. An ambiguous acknowledgment
        // might already have consumed a slot, so never repeat the debit.
        if (put !== null) {
            if (!reservationWritten(put, objKey, next, cur?.etag)) throw new Error('Unverified download claim');
            return true;
        }
    }
    return false;
}

/** Today's file downloads and this month's metered PDFs, as claimDownload counts them (for /account). */
export async function readDownloadUsage(email: string, now = new Date()): Promise<{ today: number; pdfs: number }> {
    const day = now.toISOString().slice(0, 10);
    const key = `quota/dl/${await sha256Hex(email)}.json`;
    const store = bucket();
    if (!store && !LOCAL) throw new Error('Missing download counter store');
    const cur = store ? await store.get(key) : null;
    if (cur !== null && !versionedObject(cur, key)) throw new Error('Unverified download counter');
    // unreadable throws, as claimDownload refuses it: callers show it as unknown, never as zero
    const usage = cur ? downloadUsage(await cur.json(), day) : { today: 0, pdfs: 0 };
    if (!usage) throw new Error('Newer download counter');
    return usage;
}

/** Which saved board: basketball keeps its own, since the two boards' ESPN athlete ids can coincide. */
export type ProLeague = 'cfb' | 'mbb';
const boardKey = (email: string, league: ProLeague = 'cfb') => (league === 'mbb' ? `pro:board-mbb:${email}` : `pro:board:${email}`);

export async function readBoard(email: string, league: ProLeague = 'cfb'): Promise<string[]> {
    const raw = await kv().get(boardKey(email, league), 'json');
    return Array.isArray(raw) ? raw.map(String) : [];
}

/** Keeps the newest 500, so a save past the limit drops the oldest one, never the one just made. */
export async function writeBoard(email: string, keys: string[], league: ProLeague = 'cfb'): Promise<void> {
    await kv().put(boardKey(email, league), JSON.stringify([...new Set(keys)].slice(-500)));
}

// A stale form cannot sign someone up between portal windows. Stopping
// previously saved emails remains available whether or not the job is on.
export function digestEnabled(): boolean {
    return mailBindings().PRO_DIGEST_ENABLED === '1';
}

export async function readFilters(email: string): Promise<BoardFilters | 'invalid' | null> {
    const saved = await kv().get('pro:filters:' + email);
    if (saved === null) return null;
    // A saved metric can be retired. Dropping it via the forgiving board
    // parser would widen the subscription. Keep Stop available for repair.
    let raw: unknown;
    try { raw = JSON.parse(saved); } catch { return 'invalid'; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
    const entries = Object.entries(raw);
    if (entries.some(([key, value]) => key === 'min' ? typeof value !== 'number' : typeof value !== 'string')) return 'invalid';
    const filters = parseBoardFilters(raw as Record<string, unknown>);
    return entries.every(([key, value]) => Object.hasOwn(filters, key) && filters[key as keyof BoardFilters] === value)
        ? filters : 'invalid';
}

export async function writeFilters(email: string, f: BoardFilters | null): Promise<void> {
    if (f) await kv().put(`pro:filters:${email}`, JSON.stringify(f));
    else await kv().delete(`pro:filters:${email}`);
}

/** every email address in a text, replaced with `<address>` (for logs) */
export const redactAddresses = (text: string) => text.replace(/[^\s"'<>,;:]+@[^\s"'<>,;]+/g, '<address>');

/**
 * Send one plain-text email through Resend's HTTP API when RESEND_API_KEY is set;
 * otherwise, locally, log it (the magic link appears in the dev terminal). A deployed
 * Worker without the key logs only that it could not send: a login link in the
 * Worker logs would be a credential anyone with log access could use. Never throws.
 */
export async function sendEmail(msg: { to: string; subject: string; text: string; replyTo?: string; idempotencyKey?: string }): Promise<boolean> {
    const key = mailBindings().RESEND_API_KEY;
    if (!key) {
        if (LOCAL) {
            console.info(`[pro email, not sent: RESEND_API_KEY unset] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
            return true;
        }
        console.error(`[pro email] RESEND_API_KEY unset: "${msg.subject}" not sent`);
        return false;
    }
    try {
        const r = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
                // Resend sends a repeated key's request once (24 hours), so a retry after a timeout can't mail twice
                ...(msg.idempotencyKey ? { 'Idempotency-Key': msg.idempotencyKey } : {}),
            },
            body: JSON.stringify({
                from: mailBindings().PRO_EMAIL_FROM || 'Game on Paper <pro@gameonpaper.com>',
                to: [msg.to], subject: msg.subject, text: msg.text,
                ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
            }),
            signal: AbortSignal.timeout(10_000),
        });
        // a validation error can echo the address back: the log keeps the status and the message, never an address
        // (redacted before the cut, so a cut can never leave the local part of one behind)
        if (r.ok) return true;
        // every other status is a failure, a 409 for a reused key included: Resend doesn't say a failed request leaves
        // no key behind, so the 409 can't prove the email went out (the caller retries until the key expires)
        // the envelope's own addresses go first, as written and as a JSON body escapes them (a " comes back as \"):
        // the generic filter misses a local part with ' or ". Longest first, so an address inside another one
        // (team@x.com in saiem.team@x.com) can't leave the longer one's prefix behind.
        let body = await r.text();
        const forms = [msg.to, msg.replyTo].flatMap((a) => (a ? [JSON.stringify(a).slice(1, -1), a] : []));
        for (const form of forms.sort((x, y) => y.length - x.length)) body = body.split(form).join('<address>');
        console.error(`[pro email] Resend ${r.status}: ${redactAddresses(body).slice(0, 300)}`);
        return false;
    } catch (err) {
        console.error(`[pro email] ${err}`);
        return false;
    }
}

const LOCAL = import.meta.env.DEV || import.meta.env.MODE === 'test';

// The synthetic stand-in for the bucket: test/fixtures/pro/<key without "pro/">.
async function fixtureText(key: string): Promise<string | null> {
    const files = import.meta.glob('../../test/fixtures/pro/**/*.{json,csv}', { query: '?raw', import: 'default' });
    const load = files[`../../test/fixtures/pro/${key.replace(/^pro\//, '')}`];
    return load ? ((await load()) as string) : null;
}

/**
 * An R2 key a viewer may download through /pro/file: a PDF or CSV under pro/, no traversal, no
 * oddities. Never JSON: a profile's JSON carries PFF grades and counts, which no file may hand out
 * (contract.md); pages read the JSON server side through proObject instead.
 */
export function isProKey(key: string): boolean {
    // a name may end '.pff.pdf', the PFF report (proRequirement gates it to program/agency); never '.pff.csv'
    if (isPffReportKey(key)) return true;
    return /^pro\/[A-Za-z0-9_\-/]+(\.pdf|\.csv)$/.test(key) && !key.includes('//') && !key.includes('..');
}

/** A JSON artifact from the bucket, parsed; null when missing or unreadable. */
export async function proObject<T = unknown>(key: string): Promise<T | null> {
    try {
        const obj = await env.PRO_BUCKET?.get(key);
        if (obj) return (await obj.json()) as T;
        if (LOCAL) {
            const text = await fixtureText(key);
            return text === null ? null : (JSON.parse(text) as T);
        }
    } catch {
        // JSON parser errors can contain licensed excerpts. Neither an
        // exception nor the report's object key belongs in request logs.
        console.error('[pro] report read failed');
    }
    return null;
}

/** scarcity: the cycle's live table (P4 jobs opening per starter-caliber entrant); check: the board's
 * own backtest once the next season exists. Both from gop-pro portal.py, both optional. */
export type PortalBoard = {
    rendered: string; window?: string; entrants: BoardEntrant[]
    scarcity?: { unit: string; jobs: number | null; supply: number | null; scarcity: number | null }[]
    check?: { unit: string; n: number; rmse: number; rmse_same: number; cover80: number; variant: string }[]
};

// Both board pages iterate these collections. Treat malformed collections
// as an unavailable cycle instead of failing during rendering or delivery.
function isPortalBoard(raw: unknown): raw is PortalBoard {
    const board = raw as Partial<PortalBoard> | null;
    const rows = (value: unknown) => Array.isArray(value) && value.every(row =>
        row !== null && typeof row === 'object' && !Array.isArray(row));
    return typeof board?.rendered === 'string' && rows(board.entrants)
        && (board.scarcity == null || rows(board.scarcity))
        && (board.check == null || rows(board.check));
}

/** The newest portal board: this cycle's once its window opens, else the last cycle's
 * (a cycle is keyed by its fall season: 2025-26 is pro/2025/portal). */
export async function latestBoard(season = PRO_SEASON): Promise<{ season: number; board: PortalBoard } | null> {
    for (const s of [season, season - 1]) {
        const board = await shapedFile(`pro/${s}/portal/board.json`, isPortalBoard);
        if (board) return { season: s, board };
    }
    return null;
}

/** The teams of one board's match files and one team's file (gop-pro match.py), both of the board's own season. */
export const matchTeams = (season: number) => shapedFile(`pro/${season}/portal/match/teams.json`, isMatchTeams);
export const teamMatch = (season: number, teamId: number) => shapedFile(`pro/${season}/portal/match/${teamId}.json`, isTeamMatch);

/** The roster budget (gop-pro budget.py), of the newest season that has one. */
export async function budgetDoc(season = PRO_SEASON): Promise<BudgetDoc | null> {
    return await shapedFile(`pro/${season}/budget.json`, isBudgetDoc) ?? await shapedFile(`pro/${season - 1}/budget.json`, isBudgetDoc);
}

/** The football transfer fit files (gop-pro fit.py site), keyed by the season the player would play next: the newest first. */
async function newestFit<T>(name: string, is: (raw: unknown) => raw is T): Promise<T | null> {
    return await shapedFile(`pro/${PRO_SEASON + 1}/fit/${name}.json`, is) ?? await shapedFile(`pro/${PRO_SEASON}/fit/${name}.json`, is);
}
export const fitIndex = (): Promise<FitIndex | null> => newestFit('index', isFitIndex);
export const fitReport = async (id: string): Promise<FitReport | null> => (/^\d{1,12}$/.test(id) ? newestFit(id, isFitReport) : null);

/** One JSON file, or null (logged) when it parses but isn't the shape its page reads. */
async function shapedFile<T>(key: string, is: (raw: unknown) => raw is T): Promise<T | null> {
    const raw = await proObject(key);
    if (raw === null || is(raw)) return raw;
    console.error('[pro] invalid report format');
    return null;
}

/**
 * One men's college basketball file, `pro/mbb/<season>/<rest>`: this season's once its portal window is published, else
 * the season before's. The file's own `season` says which it is, and the pages label and link by that.
 */
export async function proMbbObject<T = unknown>(rest: string, season = PRO_MBB_SEASON): Promise<T | null> {
    return await proObject<T>(`pro/mbb/${season}/${rest}`) ?? await proObject<T>(`pro/mbb/${season - 1}/${rest}`);
}

/** College transfer impact, men and women (`pro/mbb/impact/`): pages only, no file rule opens it for download. */
export const mbbImpactIndex = () => proObject<ImpactIndex>('pro/mbb/impact/index.json');
export const mbbImpactSeason = (league: ImpactLeague, season: number) => proObject<ImpactSeason>(`pro/mbb/impact/${league}/${season}.json`);
export const mbbImpactMoves = (league: ImpactLeague, season: number) => proObject<ImpactMoves>(`pro/mbb/impact/${league}/${season}-moves.json`);

/** The men's roster builder and transfer fit (`pro/mbb/builder/`): one file, the season its index names. Pages only, as above. */
export async function mbbBuilder(): Promise<BuilderDoc | null> {
    const index = await proObject<BuilderIndex>('pro/mbb/builder/index.json');
    return index && readBuilder(await proObject<BuilderFile>(`pro/mbb/builder/${index.season}.json`));
}

const CONTENT_TYPES: Record<string, string> = { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', json: 'application/json' };

function validReport(obj: Pick<R2Object, 'key' | 'size' | 'range'>, key: string) {
    return obj.key === key && wholeObject(obj);
}

/** A file to stream to an entitled viewer (the route checks entitlement first). */
export async function proFile(key: string, head = false): Promise<{ body: BodyInit | null; contentType: string; size: number } | null> {
    const contentType = CONTENT_TYPES[key.split('.').pop() ?? ''] ?? 'application/octet-stream';
    // Never open a private report stream just to answer a metadata probe.
    if (head && env.PRO_BUCKET) {
        const meta = await env.PRO_BUCKET.head(key);
        if (meta !== null) {
            if (!validReport(meta, key)) throw new Error('Invalid report metadata');
            return { body: null, contentType, size: meta.size };
        }
    }
    const obj = head ? null : await env.PRO_BUCKET?.get(key);
    if (obj) {
        // Refuse an empty or mismatched report before claiming a download.
        // Never fall through to the local fixture on a bad object.
        if (!validReport(obj, key)
            || !(obj.body instanceof ReadableStream) || obj.bodyUsed || obj.body.locked) {
            if (obj.body instanceof ReadableStream) await obj.body.cancel().catch(() => {});
            throw new Error('Invalid report object');
        }
        return { body: obj.body, contentType, size: obj.size };
    }
    if (LOCAL) {
        const text = await fixtureText(key);
        if (text !== null) return { body: head ? null : text, contentType, size: new TextEncoder().encode(text).byteLength };
    }
    return null;
}

/**
 * The 7 a.m. portal digest (plan 3.3): every entitled user with saved filters gets
 * the entrants who entered in [since, until) that match them -- yesterday, from the
 * cron, so no entrant is mailed twice. Called from worker.ts only when
 * PRO_DIGEST_ENABLED is "1"; `send` is injectable so a dry run sends nothing.
 * ponytail: lists every pro:filters: key each morning -- fine into the low
 * thousands of users; a per-filter index if it ever is not.
 */
export async function runProDigest(since: string, until: string, origin = 'https://gameonpaper.com',
                                   send: typeof sendEmail = sendEmail): Promise<number> {
    // Delivery must never fall back to entrants from the previous cycle.
    const board = await shapedFile(`pro/${PRO_SEASON}/portal/board.json`, isPortalBoard);
    if (!board) return 0;
    const rows = board?.entrants ?? [];
    // A mutable listing may repeat a key across cursor pages. A failed
    // send can be an acknowledgement loss, so guard attempts, not receipts.
    const attempted = new Set<string>();
    let sent = 0;
    let cursor: string | undefined;
    do {
        const page: KVNamespaceListResult<unknown, string> = await kv().list({ prefix: 'pro:filters:', cursor });
        for (const { name } of page.keys) {
            const email = name.slice('pro:filters:'.length);
            if (attempted.has(email)) continue;
            // Filters outlive the add-on. The scheduled job has no page
            // middleware, so recheck the board before reading any filters.
            const viewer = await readEntitlement(email);
            if (!viewer || !proAllows(viewer, '/pro/portal')) continue;
            const f = await readFilters(email);
            if (!f || f === 'invalid') continue;
            const text = digestText(digestEntrants(rows, since, until, f), f, origin);
            if (!text) continue;
            attempted.add(email);
            if (await send({ to: email, subject: 'Portal digest: new entrants on your board filters', text })) sent++;
        }
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return sent;
}
