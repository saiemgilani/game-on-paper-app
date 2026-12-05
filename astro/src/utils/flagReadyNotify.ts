// "Ready to proof" emails (ACC-2026-0143): when a 'preview' flag's nightly evidence card passes and nobody has voted on
// it yet, each named reviewer gets one email for that flag, and another only when the card's verdict digest changes.
// The pure half: who gets mail, which flags are ready, and what the email says. resources/flagReadyNotify.ts reads the
// published index, keeps the per-flag throttle in GOP_ADMIN and sends through the site's Resend sender.
//
// Recipients are the named admin accounts (ADMIN_ACCOUNTS) that have an address in the FLAG_REVIEW_EMAILS secret, a
// JSON object of account name to address, e.g. {"saiem":"...","jack":"..."}. No address is ever in code; an unset
// secret means no email at all, so setting it with the owner's address alone is the staged first send.

import type { AdminAccount, AdminRole } from './adminSession';
import type { FeatureState } from './features';
import { isEmail } from './pro';

/** where the nightly flag-evidence job publishes (the pr-previews branch; .github/workflows/flag-evidence.yml) */
export const FLAG_EVIDENCE_BASE = 'https://raw.githubusercontent.com/saiemgilani/game-on-paper-app/pr-previews/flag-evidence/';
/** the throttle record per flag in GOP_ADMIN: {<account>: <verdict digest last emailed to it>} */
export const notifyKey = (flag: string) => `flagnotify:${flag}`;
/** the votes spec's key prefix (ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md §4): one key per voter */
export const voteKeyPrefix = (flag: string) => `flagvote:${flag}:`;
/** at most this many emails per run: hourly, that keeps a backlog under Resend's free 100 a day with room for sign-ins */
export const MAX_EMAILS_PER_RUN = 3;
/**
 * The admin Flags tab, where a vote is cast (spec phases P4/P5), is not built yet. While this is false the email still
 * names the page, says it is not live, and asks for the verdict by reply (the reply goes to the owner).
 */
export const VOTE_PAGE_LIVE = false;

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
    routes?: string[];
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

/** a route with ?view=preview added, so a signed-in admin sees it with every preview flag on (utils/adminView.ts) */
export function previewUrl(origin: string, route: string): string {
    const u = new URL(route, origin);
    u.searchParams.set('view', 'preview');
    return u.href;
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
    const routes = (entry.routes ?? []).slice(0, 4);
    const when = entry.generated_at ? entry.generated_at.slice(0, 16).replace('T', ' ') + ' UTC' : 'the latest run';
    const lines = [
        `Hi ${reviewer.name},`,
        '',
        `The preview flag ${flag} passed its automated evidence checks (${when}) and is ready for you to proof before it goes live.`,
        '',
        'What it does:',
        entry.summary?.trim() || `(no description yet: see the comment above '${flag}' in astro/src/utils/features.ts)`,
        '',
    ];
    if (routes.length) {
        lines.push(`Pages to check (sign in at ${origin}/admin first; ?view=preview shows them with the flag on):`,
            ...routes.map((r) => `- ${previewUrl(origin, r)}`), '');
    }
    lines.push(`Evidence screenshots${entry.method === 'local-build' ? ' (a production build of the same commit, run on the CI runner)' : ''}:`);
    if (shots.length) lines.push(...shots.map((s) => `- ${s.route}, ${s.device === 'mobile' ? 'phone' : s.device}: ${FLAG_EVIDENCE_BASE}${s.path}`));
    lines.push(`- the full card: ${FLAG_EVIDENCE_BASE}${flag}/evidence.json`, '');
    lines.push(`Vote: ${origin}/admin/flags/${flag}`);
    const replyToOwner = !VOTE_PAGE_LIVE && owner && owner.email !== reviewer.email;
    if (!VOTE_PAGE_LIVE) {
        lines.push(`The Flags tab that takes votes is not live yet. Until it is, reply to this email with approve, abstain or block`
            + ` and one line on what you checked${replyToOwner ? `; the reply goes to ${owner.name}` : ''}.`);
    }
    lines.push('', 'You get one email per flag each time its evidence changes, and none once the flag is on or has a vote.');
    return {
        to: reviewer.email,
        subject: `Ready to proof: ${flag}`,
        text: lines.join('\n'),
        ...(replyToOwner ? { replyTo: owner.email } : {}),
    };
}
