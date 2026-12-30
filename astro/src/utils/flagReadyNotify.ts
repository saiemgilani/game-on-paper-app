// "Ready to proof" emails (ACC-2026-0143): when a 'preview' flag's nightly evidence card passes and nobody has voted on
// that evidence yet, each named reviewer gets one email for that flag, and another only when the card's verdict digest
// becomes one they have not been mailed about. The pure half: who gets mail, which flags are ready, what the email says.
// resources/flagReadyNotify.ts reads the published index, keeps the per-flag throttle in GOP_ADMIN and sends through
// the site's Resend sender.
//
// Recipients are the named admin accounts (ADMIN_ACCOUNTS) that have an address in the FLAG_REVIEW_EMAILS secret, a
// JSON object of account name to address, e.g. {"saiem":"...","jack":"..."}, plus the reviewers the Accounts tab manages
// (utils/adminAccounts.ts, flag 'admin-accounts' not 'off'), at the address the owner set for each (withUiReviewers).
// No address is ever in code. With neither source set, nothing is sent. Records and votes are kept per account name, so
// a name keeps them across a move from the secret to the tab; a removed name is not reused for another person, who
// would inherit them.

import { slug } from '../../scripts/lib/evidence-shot.mjs';
import { currentVoteTime, voteLifetime } from '../../scripts/lib/evidence-verdict.mjs';
import { ADMIN_USERNAME_RE, type AdminAccount, type AdminRole } from './adminSession';
import { flagStatePath } from '../features/flags/registry';
import type { FeatureState } from './features';
import { isEmail } from './pro';

/** where the nightly flag-evidence job publishes (the pr-previews branch; .github/workflows/flag-evidence.yml) */
export const FLAG_EVIDENCE_BASE = 'https://raw.githubusercontent.com/saiemgilani/game-on-paper-app/pr-previews/flag-evidence/';
/**
 * The throttle record in GOP_ADMIN, one key per flag and reviewer: [the verdict digests emailed, newest first], written
 * only after Resend accepted the email. One key per reviewer: KV takes one write a second to a key.
 */
export const notifyKey = (flag: string, user: string) => `flagnotify:${flag}:${user}`;
/**
 * The email being sent to a reviewer about one digest, written before its first attempt: `{digest, at, subject, text}`
 * (`at` for diagnosis; no address: those are read from their sources each time). One per digest, so a newer digest never
 * replaces it. Until the record says mailed, every retry resends exactly this subject and text under
 * readyIdempotencyKey, and Resend sends a repeated key and body once in 24 hours. It has no age limit, so a later
 * night's text never reaches a retry. The bound: a retry more than 24 hours after an attempt whose outcome was
 * unknown (a timeout after Resend accepted it, a run cut short, a record write that failed) can deliver a second
 * copy. That takes the flag leaving the due list for a day (a failing night, a digest flip, a vote later withdrawn)
 * or KV writes failing that long. A changed address (the reviewer's, or the owner's reply-to) or reply policy (the
 * owner's address removed, VOTE_PAGE_LIVE turned on) between that attempt and its retry gives the retry a new key, so
 * it can deliver a second copy within the day too.
 */
export const pendingKey = (flag: string, user: string, digest: string) => `flagnotify-pending:${flag}:${user}:${digest}`;
/**
 * A reviewer whose send failed is skipped for FAILED_BACKOFF_MS: `flagnotify-down:<account>` = the failed run's time
 * (ms), with a TTL to clean it up. One bad address then costs an attempt every few hours, and the reviewers after it
 * in order still get the run's sends instead of the same failing ones taking the cap each hour.
 */
export const downKey = (user: string) => `flagnotify-down:${user}`;
/** just under three hours, so the third hourly run after a failure tries again even if it starts a little early */
export const FAILED_BACKOFF_MS = 3 * 3_600_000 - 300_000;
/** the record outlives the backoff: the last failure's time also decides which failing reviewer gets the run's retry, for a week */
export const FAILED_KEPT_S = 7 * 86_400;
/** the time a downKey value records, or null for none or an unreadable one */
export function failedAt(value: unknown): number | null {
    const at = typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(at) ? at : null;
}
/** whether a downKey value is a failure inside the backoff (an unreadable one is not) */
export function backingOff(value: unknown, now: number): boolean {
    const at = failedAt(value);
    return at != null && now - at < FAILED_BACKOFF_MS;
}
/**
 * The Idempotency-Key for a ready email: the flag, account and digest, and a hash of the recipient, reply-to, subject
 * and text. Resend sends a repeated key and body once in 24 hours; a changed address makes a new key rather than
 * reusing one with another body (Resend's 409, which counts as failed: its docs don't say a failed request leaves no
 * key, so the 409 can't prove an email went out).
 */
export async function readyIdempotencyKey(flag: string, user: string, digest: string, m: { to: string; replyTo?: string; subject: string; text: string }): Promise<string> {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode([m.to, m.replyTo ?? '', m.subject, m.text].join('\n'))));
    return `flag-ready/${flag}/${user}/${digest}/${[...bytes.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
/** a pending email expires after a week: it is never deleted, so a KV error can't strand it */
export const PENDING_TTL_S = 7 * 86_400;
/** `reply` is the email's reply instruction (replyInstruction) when it was written */
export type PendingMail = { digest: string; at: number; reply: string; subject: string; text: string };
/**
 * The kept email for this digest, or null when there is none, it is for other evidence, it is unreadable, or its reply
 * instruction is not the one that would be written now: its text must not tell a reviewer to reply to an owner the
 * envelope no longer names, or say the Flags tab is not live once it is.
 */
export function reusablePending(value: unknown, digest: string, reply: string): PendingMail | null {
    const p = value as Partial<PendingMail> | null;
    if (!p || p.digest !== digest || p.reply !== reply || typeof p.subject !== 'string' || typeof p.text !== 'string') return null;
    return p as PendingMail;
}
/**
 * The owner's cutover (2026-12-04): no backlog. The first run with reviewers records `{at, index_at, flags: {<flag>:
 * digest}}` for every preview flag on the index then, passing or not, and sends nothing; a flag is mailed only for
 * evidence other than its baseline digest (a flag that becomes ready later with new evidence, or one added later, is).
 * Written only while the key is missing, and never from an index with no preview flags; deleting it re-baselines.
 */
export const BASELINE_KEY = 'flagnotify-baseline';
/** the baseline's digests, or null when it is missing or unreadable */
export function baselineDigests(value: unknown): Record<string, unknown> | null {
    const flags = (value as { flags?: unknown } | null)?.flags;
    return flags && typeof flags === 'object' && !Array.isArray(flags) ? flags as Record<string, unknown> : null;
}
/** the votes spec's key prefix (ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md §4): one key per voter */
export const voteKeyPrefix = (flag: string) => `flagvote:${flag}:`;
/** the owner's written overrides of a block (utils/flagVotes.ts overrideKey), one per blocker */
export const overrideKeyPrefix = (flag: string) => `flagoverride:${flag}:`;
/**
 * At most this many send attempts per run. Resend's free 100 a day is shared with Pro sign-in links, the pricing
 * contact form and the Pro digest; 2 an hour is at most 48 a day, so a backlog never crowds out a sign-in.
 */
export const MAX_EMAILS_PER_RUN = 2;
/** a vote older than this is stale (spec §3(b)), and the reviewers hear about the flag again */
export const VOTE_STALE_MS = voteLifetime;
/** the decisions that are a verdict; a withdrawn vote is not one */
const VOTE_DECISIONS = new Set(['approve', 'abstain', 'block']);
/**
 * Digests remembered per reviewer and flag. A card made from a local build hashes differently from a production one
 * with the same statuses, so a runner Cloudflare challenges every other night flips the digest A, B, A: remembering
 * the last few keeps that from mailing anyone again.
 */
export const DIGESTS_KEPT = 8;
/**
 * The admin Flags tab takes votes (GOP #659). Set false only if it is taken down: the email then says it is not live
 * and asks for the verdict by reply (the reply goes to the owner).
 */
const VOTE_PAGE_LIVE = true;

/** the cron runs every minute; the emails go at :25 past each hour (of the scheduled time, never the delivery time) */
export const flagNotifyDue = (scheduledTime: number) => new Date(scheduledTime).getUTCMinutes() === 25;

/** the run's answer when nobody has an address: the quiet state, logged only when something was ignored */
export const NO_REVIEWERS = 'no reviewer addresses (FLAG_REVIEW_EMAILS or the Accounts tab)';
/**
 * What the cron logs for a run: nothing while no source has an address (FLAG_REVIEW_EMAILS unset and no Accounts-tab
 * address: the expected state until the owner sets one), a line for everything else, a misconfigured secret or names
 * it ignored included. Names only, never an address.
 */
export function flagNotifyLog(r: { sent: number; failed: number; skipped?: string; ignored?: string[]; ready?: number }): string | null {
    if (r.skipped === NO_REVIEWERS && !r.ignored?.length) return null;
    return `flag-ready emails: ${JSON.stringify(r)}`;
}

export type Reviewer = { user: string; name: string; role: AdminRole; email: string };

/**
 * FLAG_REVIEW_EMAILS, kept to the named accounts. Never throws; a malformed secret is an `error` naming the problem
 * (never an address), and an address for a name that has no account is listed in `ignored`, never mailed. `ignored` is
 * logged, so a key that is not account-name-shaped (an address pasted as a key) is listed as `(not an account name)`.
 * One email per address: a second name with an address already listed is ignored (the owner's, then by name, wins).
 */
export function parseReviewerEmails(raw: string | undefined | null, accounts: AdminAccount[]):
    { reviewers: Reviewer[]; ignored: string[]; error?: string } {
    if (!raw || !raw.trim()) return { reviewers: [], ignored: [] };
    let obj: unknown;
    try { obj = JSON.parse(raw); } catch { return { reviewers: [], ignored: [], error: 'FLAG_REVIEW_EMAILS is not valid JSON' }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { reviewers: [], ignored: [], error: 'FLAG_REVIEW_EMAILS must be a JSON object of account name to address' };
    }
    const byUser = new Map(accounts.map((a) => [a.u, a]));
    const reviewers: Reviewer[] = [];
    const ignored: string[] = [];
    for (const [user, value] of Object.entries(obj as Record<string, unknown>)) {
        const account = byUser.get(user);
        const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
        if (!account || !isEmail(email)) { ignored.push(ADMIN_USERNAME_RE.test(user) ? user : '(not an account name)'); continue; }
        reviewers.push({ user, name: account.name, role: account.role, email });
    }
    // owner first, then by account name: a stable order, so a capped run always reaches the same people first
    reviewers.sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.user.localeCompare(b.user));
    const seen = new Set<string>();
    const unique = reviewers.filter((r) => {
        if (!seen.has(r.email)) { seen.add(r.email); return true; }
        ignored.push(`${r.user} (address already a recipient)`);
        return false;
    });
    return { reviewers: unique, ignored };
}

/**
 * The secret's reviewers plus the Accounts tab's: a UI account is mailed at the address set for it once it has chosen
 * its password, unless the secret has its name (a shadowed row never signs in) or the address is already a
 * recipient (one email per address). Skipped ones are named in `ignored`, never by address. Same order rule as
 * parseReviewerEmails: owner first, then by account name.
 */
export function withUiReviewers(fromSecret: Reviewer[], secretAccounts: AdminAccount[],
                                ui: { u: string; name: string; email?: string; mustChange: boolean }[]):
    { reviewers: Reviewer[]; ignored: string[] } {
    const secretNames = new Set(secretAccounts.map((a) => a.u));
    const addresses = new Set(fromSecret.map((r) => r.email));
    const reviewers = [...fromSecret];
    const ignored: string[] = [];
    for (const a of ui) {
        if (secretNames.has(a.u) || !a.email) continue;  // shadowed, or no address set: nothing to say
        if (a.mustChange) { ignored.push(`${a.u} (first sign-in pending)`); continue; }
        const email = a.email.trim().toLowerCase();
        if (!isEmail(email)) { ignored.push(a.u); continue; }
        if (addresses.has(email)) { ignored.push(`${a.u} (address already a recipient)`); continue; }
        addresses.add(email);
        reviewers.push({ user: a.u, name: a.name, role: 'reviewer', email });
    }
    reviewers.sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.user.localeCompare(b.user));
    return { reviewers, ignored };
}

/** one flag's entry in the published index.json (scripts/flag-evidence.mjs) */
export interface EvidenceIndexEntry {
    commit?: string;
    servedVersions?: Record<string, string[]>;
    generated_at?: string;
    method?: string;
    automated_state?: string;
    verdict_digest?: string;
    summary?: string | null;
    routes?: unknown;
    /** from the card's manifest: the other flags (or 'pro') it needs */
    requires?: unknown;
}
export interface EvidenceIndex { generated_at?: string; flags?: Record<string, EvidenceIndexEntry> }

export interface ReadyFlag { flag: string; digest: string; entry: EvidenceIndexEntry }

/**
 * The flags still 'preview' in the deployed FLAGS (a flag turned on since the card was made is not) with a
 * well-formed digest, whatever their card says, in the index's order: what the baseline records.
 */
export function previewFlags(index: EvidenceIndex | null | undefined, flags: Record<string, FeatureState>): ReadyFlag[] {
    const out: ReadyFlag[] = [];
    for (const [flag, entry] of Object.entries(index?.flags ?? {})) {
        if (flags[flag] !== 'preview' || !entry) continue;
        const digest = entry.verdict_digest ?? '';
        if (!/^[0-9a-f]{64}$/.test(digest)) continue;
        out.push({ flag, digest, entry });
    }
    return out;
}
/** the flags ready to proof: previewFlags whose card is passing */
export function readyFlags(index: EvidenceIndex | null | undefined, flags: Record<string, FeatureState>): ReadyFlag[] {
    return previewFlags(index, flags).filter((r) => r.entry.automated_state === 'passing');
}

/** the digests in a reviewer's throttle record for a flag (a list; one string reads as a list of one) */
export function mailedDigests(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((d): d is string => typeof d === 'string') : typeof value === 'string' ? [value] : [];
}

/**
 * Has someone voted on this evidence? Votes are `{decision, digest, ts, ...}` (spec §4). The Flags tab recomputes its
 * digest with the gates' and notes' real state (scripts/flag-evidence.mjs), which can differ from the index's, so a vote
 * also stores the index's `verdict_digest` it was cast against as `card_digest`, and that is what counts here (a vote
 * without one is read on `digest`). A vote on other evidence, a withdrawn one, or one older than 14 days (spec §3) is
 * not current, and the reviewers hear about the flag again. So is one with no readable `ts`: its age is unknown.
 *
 * A block is the exception (spec §3, owner 2026-12-05): it stands until its author withdraws or replaces it, or the
 * owner overrides it, whatever its age or the evidence under it, and while it stands nobody is asked to proof the flag.
 * `overrides` are the flag's `flagoverride:` records; one lifts the block it names by the vote's `id` (`block_ts` for a
 * block cast before votes had ids), as the Flags tab's tally does, and never lifts a block by the owner account
 * (`owner`, the ADMIN_ACCOUNTS owner's name; without one, a vote whose role is owner).
 */
export function hasCurrentVote(votes: unknown[], digest: string, now: number, overrides: unknown[] = [], owner?: string): boolean {
    const lifted = (v: Record<string, unknown>) => !(owner ? v.user === owner : v.role === 'owner') && overrides.some((o) => {
        if (!o || typeof o !== 'object') return false;
        const x = o as Record<string, unknown>;
        return x.user === v.user && (x.block_id ? x.block_id === v.id : x.block_ts === v.ts);
    });
    return votes.some((v) => {
        if (!v || typeof v !== 'object') return false;
        const { decision, digest: d, card_digest: cd, ts } = v as Record<string, unknown>;
        if (decision === 'block' && !lifted(v as Record<string, unknown>)) return true;
        if (typeof decision !== 'string' || !VOTE_DECISIONS.has(decision)) return false;
        if ((typeof cd === 'string' ? cd : d) !== digest) return false;
        return currentVoteTime(ts, now);
    });
}

// The mail quotes the route as plain text. URL parsing can erase control
// characters or rewrite a backslash, breaking the link to the named image.
const unsafePreviewText = (route: string) => /[\\\p{Cc}]/u.test(route);

/**
 * A site route on the preview surface, /preview/<path> (utils/preview.ts): every preview flag on, the route's own
 * query kept (/nba/cup?view=odds), and never cached. A plain URL with ?admin_view=preview would not do: only an admin
 * session reads it, and a request without the admin cookie is keyed without it (utils/cacheKey.ts), so a reviewer who is
 * not signed in as an admin gets the cached public page. null for anything that is not a path on the site (the routes come from published JSON).
 */
export function previewUrl(origin: string, route: unknown): string | null {
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || unsafePreviewText(route)) return null;
    let u: URL;
    try { u = new URL(route, origin); } catch { return null; }
    if (u.origin !== new URL(origin).origin) return null;
    return `${u.origin}/preview${u.pathname === '/' ? '' : u.pathname}${u.search}${u.hash}`;
}

/** what the email quotes of a flag's summary: whole sentences up to `max` characters, the rest left to the comment */
export function briefSummary(summary: string, max = 400): { text: string; cut: boolean } {
    const sentences = summary.split(/(?<=[.!?])\s+(?=[A-Z`'"(])/);
    // only a first sentence longer than `max` makes `text` outgrow it
    // (never half of a surrogate pair at the cut)
    const clip = (t: string) => ({ text: t.length > max ? `${t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : t, cut: true });
    let text = '';
    for (const s of sentences) {
        if (text && text.length + 1 + s.length > max) return clip(text);
        text = text ? `${text} ${s}` : s;
    }
    return text.length > max ? clip(text) : { text, cut: false };
}

const needsPro = (entry: EvidenceIndexEntry) => Array.isArray(entry.requires) && entry.requires.includes('pro');

export interface EvidenceShot { route: string; surface: string; device: string; path: string }

// A run can append a short hash when two routes share a file stem.
// Never label an unrelated or public screenshot as a preview of this page.
async function matchingShot(s: EvidenceShot, surface: 'public' | 'preview' = 'preview', routes: readonly string[] = []): Promise<boolean> {
    if (s.surface !== surface || unsafePreviewText(s.route) || (s.device !== 'mobile' && s.device !== 'desktop')) return false;
    const parts = /^shots\/([\w-]+)\/(public|preview)-(mobile|desktop)(-local)?\.jpg$/.exec(s.path);
    if (!parts || parts[2] !== surface || parts[3] !== s.device) return false;
    if (!s.route.startsWith('/') || s.route.startsWith('//')) return false;
    // The browser resolves literal and percent-encoded dot segments before
    // opening the preview. A matching file stem cannot attest to that page.
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(s.route.split(/[?#]/, 1)[0])) return false;
    const stem = slug(s.route);
    // A partial capture can omit the other page that required a suffix.
    if (parts[1] === stem) return !routes.some(route => route !== s.route && slug(route) === stem);
    if (!parts[1].startsWith(stem + '_') || parts[1].length !== stem.length + 9) return false;
    // Match the filename convention in browser.mjs for ambiguous stems.
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s.route));
    return parts[1] === stem + '_' + new DataView(digest).getUint32(0).toString(16).padStart(8, '0');
}

// Keep usable evidence on partial cards. Unlike email, the admin view can
// compare public and preview images. Never relabel a stale or ambiguous file.
export async function adminShots(card: unknown, routes: readonly string[]): Promise<EvidenceShot[]> {
    const c = card as { method?: unknown; manifest?: { viewer?: unknown; privateShots?: unknown };
        checks?: { E5?: { shots?: unknown } } } | null;
    const rows = c?.checks?.E5?.shots;
    if (!Array.isArray(rows) || c?.manifest?.privateShots || c?.manifest?.viewer ||
        (c?.method !== 'local-build' && c?.method !== 'production-preview')) return [];
    const local = c.method === 'local-build';
    const files = new Set<string>();
    const slots = new Map<string, EvidenceShot | null>();
    const ambiguous = new Set<string>();
    for (const shot of rows) {
        if (typeof shot?.path !== 'string' || !routes.includes(shot.route) ||
            !previewUrl('https://gameonpaper.com', shot.route) ||
            (shot.surface !== 'public' && shot.surface !== 'preview') ||
            shot.path.endsWith('-local.jpg') !== local || !await matchingShot(shot, shot.surface, routes)) continue;
        if (files.has(shot.path)) ambiguous.add(shot.path);
        files.add(shot.path);
        const key = [shot.device, shot.surface, shot.route].join(':');
        slots.set(key, slots.has(key) ? null : shot);
    }
    const result: EvidenceShot[] = [];
    for (const route of new Set(routes)) {
        for (const device of ['mobile', 'desktop']) {
            for (const surface of ['public', 'preview']) {
                const shot = slots.get([device, surface, route].join(':'));
                if (shot && !ambiguous.has(shot.path)) result.push(shot);
            }
        }
    }
    return result;
}

const REVIEW_PAGES = 4;

// The verdict digest does not include E5. Validate the full set before
// limiting the email to its first eight links, even on long cards.
export async function reviewShots(card: unknown): Promise<EvidenceShot[] | null> {
    const evidence = card as { method?: unknown; checks?: { E5?: { complete?: unknown; shots?: unknown } }; manifest?: { routes?: unknown } };
    const routes = evidence?.manifest?.routes;
    if (evidence?.checks?.E5?.complete !== true || !Array.isArray(routes) || !routes.length) return null;
    // An empty query or fragment can give two manifest strings (and two
    // distinct filenames) the same destination in the review email.
    const pages = new Set(routes.map(route => previewUrl('https://gameonpaper.com', route)));
    if (pages.has(null) || pages.size !== routes.length) return null;
    if (evidence.method !== 'local-build' && evidence.method !== 'production-preview') return null;
    // The display helper skips malformed previews. An extra, contradictory
    // entry must still invalidate the review, even beside a complete pair.
    const images = evidence.checks.E5.shots;
    if (!Array.isArray(images) || images.filter(image => image?.surface === 'preview').length !== routes.length * 2) return null;
    const local = evidence.method === 'local-build';
    const shots = await previewShots(card, routes.length * 2 + 1);
    if (shots.length !== routes.length * 2) return null;
    // Distinct routes can slug alike. Neither may borrow the other's file.
    if (new Set(shots.map(shot => shot.path)).size !== shots.length) return null;
    // The card may list devices out of order. Keep the phone and desktop
    // together for exactly the pages linked in the email.
    const pairs = new Map(shots.map(shot => [shot.device + ':' + shot.route, shot]));
    if (pairs.size !== shots.length || new Set(routes).size !== routes.length) return null;
    const ordered: EvidenceShot[] = [];
    for (const route of routes) {
        for (const device of ['mobile', 'desktop']) {
            const shot = pairs.get(device + ':' + route);
            if (!shot || shot.path.endsWith('-local.jpg') !== local) return null;
            ordered.push(shot);
        }
    }
    return ordered.slice(0, REVIEW_PAGES * 2);
}

/** the preview surface's phone and desktop shots from a card's E5, at most `max` */
export async function previewShots(card: unknown, max = 8): Promise<EvidenceShot[]> {
    const evidence = card as { checks?: { E5?: { shots?: unknown } }; manifest?: { routes?: unknown } } | null;
    const shots = evidence?.checks?.E5?.shots;
    const routes = evidence?.manifest?.routes;
    if (!Array.isArray(shots)) return [];
    const result: EvidenceShot[] = [];
    for (const shot of shots) {
        if (result.length >= max) break;
        if (typeof shot?.path !== 'string' || typeof shot.route !== 'string') continue;
        if (routes !== undefined && !(Array.isArray(routes) && routes.includes(shot.route))) continue;
        if (await matchingShot(shot)) result.push(shot);
    }
    return result;
}

// until the Flags tab takes votes, a reviewer's verdict goes to the owner by reply; with no owner address listed (or to
// the owner), the email only says the tab is not live, never "reply" to the no-reply sender
const replyGoesToOwner = (reviewer: Reviewer, owner: Reviewer | undefined): owner is Reviewer =>
    !VOTE_PAGE_LIVE && !!owner && owner.email !== reviewer.email;
/** the email's reply line ('' once the Flags tab takes votes); a kept email is reused only while it is unchanged */
export function replyInstruction(reviewer: Reviewer, owner: Reviewer | undefined): string {
    if (VOTE_PAGE_LIVE) return '';
    return replyGoesToOwner(reviewer, owner)
        ? `The Flags tab that takes votes is not live yet. Until it is, reply to this email with approve, abstain or block`
            + ` and one line on what you checked; the reply goes to ${owner.name}.`
        : 'The Flags tab that takes votes is not live yet.';
}

export function composeReadyEmail(o: {
    flag: string; entry: EvidenceIndexEntry; shots: EvidenceShot[]; reviewer: Reviewer; owner: Reviewer | undefined; origin: string;
}): { to: string; subject: string; text: string; replyTo?: string } {
    const { flag, entry, shots, reviewer, owner, origin } = o;
    const pages = (Array.isArray(entry.routes) ? entry.routes : []).map((r) => previewUrl(origin, r)).filter((u): u is string => !!u).slice(0, REVIEW_PAGES);
    const when = typeof entry.generated_at === 'string' ? entry.generated_at.slice(0, 16).replace('T', ' ') + ' UTC' : 'the latest run';
    const comment = `the comment above '${flag}' in ${flagStatePath(flag)}`;
    const summary = typeof entry.summary === 'string' && entry.summary.trim() ? briefSummary(entry.summary.trim()) : null;
    const lines = [
        `Hi ${reviewer.name},`,
        '',
        `The preview flag ${flag} passed its automated evidence checks (${when}) and is ready for you to proof before it goes live.`,
        '',
        'What it does:',
        summary ? (summary.cut ? `${summary.text} (more in ${comment})` : summary.text) : `(no description yet: see ${comment})`,
        '',
    ];
    if (pages.length) {
        lines.push(`Pages to check, on the preview surface (turn preview on from ${origin}/admin first; without it these open the public page):`,
            ...pages.map((u) => `- ${u}`));
        // a Pro page renders for an entitled viewer only: preview alone gets its sign-in page
        if (needsPro(entry)) lines.push('These are Pro pages: they also need a Pro entitlement on your address (set one from /admin).');
        lines.push('');
    }
    lines.push(`Evidence screenshots${entry.method === 'local-build' ? ' (a production build of the same commit, run on the CI runner)' : ''}:`);
    if (shots.length) lines.push(...shots.map((s) => `- ${s.route}, ${s.device === 'mobile' ? 'phone' : s.device}: ${FLAG_EVIDENCE_BASE}${s.path}`));
    lines.push(`- the full card: ${FLAG_EVIDENCE_BASE}${flag}/evidence.json`, '');
    lines.push(`Vote: ${origin}/admin/flags/${flag}`);
    const reply = replyInstruction(reviewer, owner);
    if (reply) lines.push(reply);
    const replyToOwner = replyGoesToOwner(reviewer, owner);
    lines.push('', 'You get one email per flag each time its evidence changes, and none once the flag is on, has a vote on its current evidence or has a block that stands.');
    return {
        to: reviewer.email,
        subject: `Ready to proof: ${flag}`,
        text: lines.join('\n'),
        ...(replyToOwner ? { replyTo: owner.email } : {}),
    };
}
