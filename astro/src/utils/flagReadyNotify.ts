// "Ready to proof" emails (ACC-2026-0143): when a 'preview' flag's nightly evidence card passes and nobody has voted on
// that evidence yet, each named reviewer gets one email for that flag, and another only when the card's verdict digest
// becomes one they have not been mailed about. The pure half: who gets mail, which flags are ready, what the email says.
// resources/flagReadyNotify.ts reads the published index, keeps the per-flag throttle in GOP_ADMIN and sends through
// the site's Resend sender.
//
// Recipients are the named admin accounts (ADMIN_ACCOUNTS) that have an address in the FLAG_REVIEW_EMAILS secret, a
// JSON object of account name to address, e.g. {"saiem":"...","jack":"..."}. No address is ever in code; an unset
// secret means no email at all, so setting it with the owner's address alone is the staged first send.

import type { AdminAccount, AdminRole } from './adminSession';
import type { FeatureState } from './features';
import { isEmail } from './pro';

/** where the nightly flag-evidence job publishes (the pr-previews branch; .github/workflows/flag-evidence.yml) */
export const FLAG_EVIDENCE_BASE = 'https://raw.githubusercontent.com/saiemgilani/game-on-paper-app/pr-previews/flag-evidence/';
/** the throttle record per flag in GOP_ADMIN: {<account>: [the verdict digests already emailed to it, newest first]} */
export const notifyKey = (flag: string) => `flagnotify:${flag}`;
/** the votes spec's key prefix (ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md §4): one key per voter */
export const voteKeyPrefix = (flag: string) => `flagvote:${flag}:`;
/** at most this many send attempts per run: hourly, that keeps a backlog under Resend's free 100 a day with room for sign-ins */
export const MAX_EMAILS_PER_RUN = 3;
/**
 * Digests remembered per reviewer and flag. A card made from a local build hashes differently from a production one
 * with the same statuses, so a runner Cloudflare challenges every other night flips the digest A, B, A: remembering
 * the last few keeps that from mailing anyone again.
 */
export const DIGESTS_KEPT = 8;
/**
 * The admin Flags tab, where a vote is cast (spec phases P4/P5), is not built yet. While this is false the email still
 * names the page, says it is not live, and asks for the verdict by reply (the reply goes to the owner).
 */
export const VOTE_PAGE_LIVE = false;

/** the cron runs every minute; the emails go at :25 past each hour (of the scheduled time, never the delivery time) */
export const flagNotifyDue = (scheduledTime: number) => new Date(scheduledTime).getUTCMinutes() === 25;

/**
 * What the cron logs for a run: nothing while FLAG_REVIEW_EMAILS is unset (the expected state until the owner sets it),
 * a line for everything else, a misconfigured secret or names it ignored included. Names only, never an address.
 */
export function flagNotifyLog(r: { sent: number; failed: number; skipped?: string; ignored?: string[]; ready?: number }): string | null {
    if (r.skipped === 'no reviewer addresses (FLAG_REVIEW_EMAILS)' && !r.ignored?.length) return null;
    return `flag-ready emails: ${JSON.stringify(r)}`;
}

export type Reviewer = { user: string; name: string; role: AdminRole; email: string };

/**
 * FLAG_REVIEW_EMAILS, kept to the named accounts. Never throws; a malformed secret is an `error` naming the problem
 * (never an address), and an address for a name that has no account is listed in `ignored`, never mailed.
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
        if (!account || !isEmail(email)) { ignored.push(user); continue; }
        reviewers.push({ user, name: account.name, role: account.role, email });
    }
    // owner first, then by account name: a stable order, so a capped run always reaches the same people first
    reviewers.sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.user.localeCompare(b.user));
    return { reviewers, ignored };
}

/** one flag's entry in the published index.json (scripts/flag-evidence.mjs) */
export interface EvidenceIndexEntry {
    generated_at?: string;
    method?: string;
    automated_state?: string;
    verdict_digest?: string;
    summary?: string | null;
    routes?: unknown;
    /** from the card's manifest: the leagues it renders on and the other flags it needs on */
    leagues?: unknown;
    requires?: unknown;
}
export interface EvidenceIndex { generated_at?: string; flags?: Record<string, EvidenceIndexEntry> }

export interface ReadyFlag { flag: string; digest: string; entry: EvidenceIndexEntry }

/**
 * The flags ready to proof: still 'preview' in the deployed FLAGS (a flag turned on since the card was made is not),
 * with a passing card and a well-formed digest, in the index's order.
 */
export function readyFlags(index: EvidenceIndex | null | undefined, flags: Record<string, FeatureState>): ReadyFlag[] {
    const out: ReadyFlag[] = [];
    for (const [flag, entry] of Object.entries(index?.flags ?? {})) {
        if (flags[flag] !== 'preview' || !entry || entry.automated_state !== 'passing') continue;
        const digest = entry.verdict_digest ?? '';
        if (!/^[0-9a-f]{64}$/.test(digest)) continue;
        out.push({ flag, digest, entry });
    }
    return out;
}

/** the digests a reviewer has been mailed about for a flag (an older record held one string) */
export function mailedDigests(record: Record<string, unknown> | null | undefined, user: string): string[] {
    const v = record?.[user];
    return Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string') : typeof v === 'string' ? [v] : [];
}

/**
 * Has someone voted on this evidence? Votes are `{decision, digest, ...}` (spec §4); a vote cast on another digest
 * is stale (spec §3), so the card has changed since and the reviewers hear about it again.
 */
export function hasCurrentVote(votes: unknown[], digest: string): boolean {
    return votes.some((v) => !!v && typeof v === 'object' && (v as { digest?: unknown }).digest === digest);
}

/** the basketball league namespaces, each its own flag (middleware gates /nba/** etc. on it) */
const NAMESPACE_FLAGS = new Set(['nba', 'wnba', 'mbb', 'wbb']);

/**
 * A site route as a signed-in admin opens it with the flag on (utils/adminView.ts): ?view=preview (every preview flag
 * on). A route that already uses `view` for its own content (/nba/cup?view=odds) keeps it, and gets ?flags= with
 * `flagsOn` instead. null for anything that is not a path on the site (the routes come from published JSON).
 */
export function previewUrl(origin: string, route: unknown, flagsOn: string[] = []): string | null {
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || route.includes('\\')) return null;
    let u: URL;
    try { u = new URL(route, origin); } catch { return null; }
    if (u.origin !== new URL(origin).origin) return null;
    if (u.searchParams.has('view') && flagsOn.length) u.searchParams.set('flags', flagsOn.map((f) => `${f}:on`).join(','));
    else if (!u.searchParams.has('view')) u.searchParams.set('view', 'preview');
    else return null;
    return u.href;
}

/** the flags a route needs on to show this one: itself, the flags its manifest requires, its basketball namespaces */
export function flagsNeeded(flag: string, entry: Pick<EvidenceIndexEntry, 'leagues' | 'requires'>): string[] {
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[a-z0-9-]+$/.test(x)) : []);
    return [...new Set([flag, ...list(entry.requires), ...list(entry.leagues).filter((l) => NAMESPACE_FLAGS.has(l))])];
}

export interface EvidenceShot { route: string; surface: string; device: string; path: string }

/** the preview surface's phone and desktop shots from a card's E5, at most `max` */
export function previewShots(card: unknown, max = 8): EvidenceShot[] {
    const shots = (card as { checks?: { E5?: { shots?: unknown } } } | null)?.checks?.E5?.shots;
    if (!Array.isArray(shots)) return [];
    return shots
        .filter((s): s is EvidenceShot => !!s && typeof s.path === 'string' && typeof s.route === 'string'
            && s.surface === 'preview' && /^shots\/[\w./-]+$/.test(s.path) && !s.path.includes('..'))
        .slice(0, max);
}

export function composeReadyEmail(o: {
    flag: string; entry: EvidenceIndexEntry; shots: EvidenceShot[]; reviewer: Reviewer; owner: Reviewer | undefined; origin: string;
}): { to: string; subject: string; text: string; replyTo?: string } {
    const { flag, entry, shots, reviewer, owner, origin } = o;
    const needed = flagsNeeded(flag, entry);
    const pages = (Array.isArray(entry.routes) ? entry.routes : []).map((r) => previewUrl(origin, r, needed)).filter((u): u is string => !!u).slice(0, 4);
    const when = typeof entry.generated_at === 'string' ? entry.generated_at.slice(0, 16).replace('T', ' ') + ' UTC' : 'the latest run';
    const lines = [
        `Hi ${reviewer.name},`,
        '',
        `The preview flag ${flag} passed its automated evidence checks (${when}) and is ready for you to proof before it goes live.`,
        '',
        'What it does:',
        (typeof entry.summary === 'string' && entry.summary.trim()) || `(no description yet: see the comment above '${flag}' in astro/src/utils/features.ts)`,
        '',
    ];
    if (pages.length) {
        lines.push(`Pages to check (sign in at ${origin}/admin first; ?view=preview or ?flags= shows them with the flag on):`,
            ...pages.map((u) => `- ${u}`));
        // a Pro page renders for an entitled viewer only: an admin session alone gets its sign-in page
        if (needed.includes('pro')) lines.push('These are Pro pages: they also need a Pro entitlement on your address (set one from /admin).');
        lines.push('');
    }
    lines.push(`Evidence screenshots${entry.method === 'local-build' ? ' (a production build of the same commit, run on the CI runner)' : ''}:`);
    if (shots.length) lines.push(...shots.map((s) => `- ${s.route}, ${s.device === 'mobile' ? 'phone' : s.device}: ${FLAG_EVIDENCE_BASE}${s.path}`));
    lines.push(`- the full card: ${FLAG_EVIDENCE_BASE}${flag}/evidence.json`, '');
    lines.push(`Vote: ${origin}/admin/flags/${flag}`);
    // until the Flags tab takes votes, a reviewer's verdict goes to the owner by reply; with no owner address listed
    // (or to the owner), the email only says the tab is not live, never "reply" to the no-reply sender
    const replyToOwner = !VOTE_PAGE_LIVE && !!owner && owner.email !== reviewer.email;
    if (!VOTE_PAGE_LIVE) {
        lines.push(replyToOwner
            ? `The Flags tab that takes votes is not live yet. Until it is, reply to this email with approve, abstain or block`
                + ` and one line on what you checked; the reply goes to ${owner!.name}.`
            : 'The Flags tab that takes votes is not live yet.');
    }
    lines.push('', 'You get one email per flag each time its evidence changes, and none once the flag is on or has a vote on its current evidence.');
    return {
        to: reviewer.email,
        subject: `Ready to proof: ${flag}`,
        text: lines.join('\n'),
        ...(replyToOwner ? { replyTo: owner!.email } : {}),
    };
}
