// The Flags tab's promotion button (ACC-2026-0134 phase P6; ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md
// §3): the owner picks approved flags, and one pull request that turns them on opens. Nothing here changes a flag. The
// Worker checks each approval again, writes the pull request's text from the cards and votes, and starts
// .github/workflows/flag-promote.yml, which edits the registry (scripts/promote-flags.mjs), pushes the branch and opens the
// pull request; the owner reviews and merges it.
//
// GH_DISPATCH_TOKEN is a fine-grained token on this repository with Actions: write alone. It can't write code (main has no
// branch protection, and a push to it deploys), but it can start or cancel any workflow here, deploy.yml included, so it
// is a deploy credential. Unset, the button is off and says so. The repository is public, so everything the pull request
// quotes is too: votes, overrides, gate notes, the caveat and the backfill items.
import { servesBuild } from '../../scripts/lib/evidence-coverage.mjs';
import { validIndexedVerdict } from '../../scripts/lib/evidence-verdict.mjs';
import { matchesEvidenceRoutes } from '../../scripts/lib/evidence-route-match.mjs';
import { EVIDENCE_BASE, gateStamps, gateStates, loadCard, noteStamp, readFlag, tabDigest, tally, type Card, type EvidenceIndex, type FlagStore, type IndexEntry, type Tally } from './flagVotes';
import type { FlagEvidence } from './flagEvidence';

const REPO = 'saiemgilani/game-on-paper-app';
const API = `https://api.github.com/repos/${REPO}`;
const PROMOTE_WORKFLOW = 'flag-promote.yml';
export const PROMOTE_RUNS = `https://github.com/${REPO}/actions/workflows/${PROMOTE_WORKFLOW}`;
/** flags in one pull request: past this it is too much to review, and each one costs the request a card and its KV reads */
export const PROMOTE_MAX = 20;
/** a workflow run's inputs are 65,535 characters together */
const BODY_MAX = 60_000;
export const promoteBranch = 'chore/promote-';

/** One request at a time: GitHub keeps a single waiting run of the workflow, so a third would cancel the second. The key
 * outlives a run (about two minutes). */
export const REQUEST_KEY = 'flagreq';
export const REQUEST_TTL_S = 5 * 60;

export interface Approval {
    flag: string; card: Card | null; store: FlagStore; t: Tally;
    /** flagVotes evidenceRevision: '' when the card was measured on the running build */
    revision?: string;
}

/** One flag's evidence, votes and outcome, read now: an approval on the page may have gone stale since it was drawn. */
export async function readApproval(kv: KVNamespace, flag: string, gateNames: string[], owner: string | null, now: number): Promise<Approval> {
    const [card, store] = await Promise.all([loadCard(flag), readFlag(kv, flag, gateNames)]);
    const digest = card ? await tabDigest(card.verdict_digest, noteStamp(store.note), gateStamps(gateNames, store.gates)) : '';
    return { flag, card, store, t: tally({ card, digest, gates: gateStates(gateNames, store.gates), note: store.note, votes: store.votes, overrides: store.overrides, owner, now }) };
}

/** The CDN caches cards and the index separately. After evidenceRevision checks the
 * declared inputs, require the vote's card and the index to describe one publication. */
export function matchesPublication({ flag, card, revision }: Approval, entry: IndexEntry | undefined, manifest: FlagEvidence): boolean {
    if (!entry || !card || !['', 'Earlier deployment', 'Different revision'].includes(revision ?? 'Missing')) return false;
    if (card.flag !== flag || card.verdict_digest !== entry.verdict_digest || card.generated_at !== entry.generated_at
        || card.automated_state !== entry.automated_state || card.commit !== entry.commit || card.method !== entry.method
        || !card.commit || !/^[a-f0-9]{40}$/.test(card.commit)) return false;
    // Match the grades the owner saw with the separately cached index.
    // Compare each check by name, independent of JSON property order.
    const grades = entry.statuses;
    if (!grades || !validIndexedVerdict(entry) || !card.checks
        || Object.keys(card.checks).length !== Object.keys(grades).length
        || !Object.entries(grades).every(([name, status]) => {
            const check = card.checks[name];
            return check && typeof check === 'object' && !Array.isArray(check) && (check.status ?? null) === status;
        })) return false;
    const routes = entry.routes;
    if (!Array.isArray(routes) || JSON.stringify(routes) !== JSON.stringify(card.manifest?.routes)) return false;
    if (!matchesEvidenceRoutes(flag, routes, manifest.routes)
        || JSON.stringify({ ...card.manifest, routes: manifest.routes }) !== JSON.stringify(manifest)) return false;
    if (card.method === 'local-build') return true;
    const build = entry.servedVersions?.[routes[0]]?.[0];
    if (card.method !== 'production-preview' || typeof build !== 'string'
        || !/^[a-f0-9]{40}-[0-9]+$/.test(build) || !build.startsWith(card.commit + '-')) return false;
    return servesBuild(entry, build) && servesBuild({ routes, servedVersions: card.servedVersions }, build);
}

// ---------------------------------------------------------------- the pull request's text

/** What a person typed, on one line that can't open a comment, a tag or a heading, mention an account, or close an issue ("fixes #12"). */
const typed = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim()
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replace(/[@#]/g, '$&\u200b').replace(/[[\]`*|\\]/g, '\\$&');
const statusLine = (card: Card) => ['E1', 'E2', 'E3', 'E4'].map((k) => `${k} ${typed(card.checks[k]?.status ?? 'not run')}`).join(', ');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

function vitals(card: Card): string {
    const rows = Array.isArray(card.checks.E3?.routes) ? card.checks.E3.routes as { cls?: unknown; lcp_ms?: unknown }[] : [];
    const most = (k: 'cls' | 'lcp_ms') => rows.map((r) => num(r?.[k])).filter((x) => x !== null).sort((a, b) => b - a)[0];
    const cls = most('cls'), lcp = most('lcp_ms');
    return [cls === undefined ? '' : `CLS ${cls.toFixed(3)}`, lcp === undefined ? '' : `LCP ${(lcp / 1000).toFixed(1)} s`].filter(Boolean).join(', ')
        + (card.method === 'local-build' && lcp !== undefined ? ' (a local build: LCP is not graded)' : '');
}
const shots = (card: Card): string[] => (Array.isArray(card.checks.E5?.shots) ? card.checks.E5.shots as { path?: unknown; surface?: unknown; device?: unknown }[] : [])
    .filter((x) => typeof x?.path === 'string' && /^shots\/[\w./-]+$/.test(x.path) && !x.path.includes('..') && x.surface !== 'public')
    .slice(0, 4).map((x) => `[${x.device === 'mobile' ? 'phone' : 'desktop'}](${EVIDENCE_BASE}${x.path})`);

// pr-evidence.yml's own rule for a route; anything else would fail its job
const ROUTE = /^\/[A-Za-z0-9/_.-]*(\?[A-Za-z0-9_.=,&-]*)?(#[A-Za-z0-9_-]*)?$/;
/** Up to four pages for the pull request's evidence, one flag after another; never a page whose screenshots are withheld. */
export function evidenceRoutes(manifests: FlagEvidence[]): string[] {
    const lists = manifests.filter((m) => !m.privateShots && !m.viewer).map((m) => m.routes.filter((r) => ROUTE.test(r)));
    const out: string[] = [];
    for (let i = 0; i < 4; i++) for (const l of lists) if (l[i] && !out.includes(l[i])) out.push(l[i]);
    return out.slice(0, 4);
}

function flagSection(a: Approval, manifest: FlagEvidence, stillOff: string[]): string {
    const { flag, card, store, t } = a;
    const c = card!, after = (store.note?.backfill ?? []).filter((b) => b.when === 'after' && !b.done);
    const prs = Array.isArray(c.checks.E6?.prs) ? (c.checks.E6.prs as unknown[]).filter((n) => Number.isInteger(n) && (n as number) > 0) : [];
    const speed = vitals(c), pictures = shots(c);
    return [
        `### \`${flag}\``,
        c.summary ? `${typed(c.summary)}\n` : '',
        `- Evidence: ${statusLine(c)}${speed ? `. ${speed}` : ''}. Card of ${typed(c.generated_at).slice(0, 16)} UTC${a.revision ? `, not measured on the build that was live when this was asked for (${a.revision.toLowerCase()})` : ''}${pictures.length ? `: ${pictures.join(', ')}` : ''}`,
        prs.length ? `- Built in ${prs.map((n) => `#${n}`).join(', ')}` : '',
        ...t.votes.filter((v) => v.decision !== 'withdraw').map((v) => `- ${typed(v.name)}: ${v.decision}${v.status === 'current' ? '' : ` (${v.status})`}${v.spotcheck || v.reason ? `. ${typed(v.spotcheck || v.reason)}` : ''}${v.override ? ` **Overridden by ${typed(v.override.by)}:** ${typed(v.override.reason)}` : ''}`),
        ...Object.entries(store.gates).filter(([, g]) => g?.cleared).map(([name, g]) => `- Gate \`${name}\` cleared by ${typed(g!.by)}: ${typed(g!.note)}`),
        store.note?.text ? `- Caveat: ${typed(store.note.text)}` : '',
        store.note?.lag ? `- Known lag: ${typed(store.note.lag.producer)}, expected ${typed(store.note.lag.expected)}` : '',
        stillOff.length ? `- **Shows nothing to visitors until these are on too:** ${stillOff.map((f) => `\`${f}\``).join(', ')}` : '',
        manifest.todo ? `- Noted in its evidence entry: ${typed(manifest.todo)}` : '',
        ...after.map((b) => `- [ ] After it is live: ${typed(b.item)}`),
    ].filter(Boolean).join('\n');
}

/** The hidden line that says which flags a promotion pull request carries (openPromotions reads it back). */
const marker = (flags: string[]) => `<!-- flag-promotion: ${flags.join(' ')} -->`;
const MARKER = /<!-- flag-promotion: ([a-z0-9 -]+) -->/;

export function promotionBody(approvals: Approval[], by: string, manifests: Record<string, FlagEvidence>, states: Record<string, string>): string {
    const flags = approvals.map((a) => a.flag);
    const routes = evidenceRoutes(flags.map((f) => manifests[f]));
    return [
        marker(flags),
        '## Summary',
        `${flags.length === 1 ? 'One preview feature goes' : `${flags.length} preview features go`} public: ${flags.map((f) => `\`${f}\``).join(', ')}. ${typed(by)} approved ${flags.length === 1 ? 'it' : 'each one'} on the admin Flags tab and asked for this pull request there. Merging it turns ${flags.length === 1 ? 'the feature' : 'them'} on for every visitor.`,
        ...approvals.map((a) => flagSection(a, manifests[a.flag], (manifests[a.flag].requires ?? []).filter((f) => states[f] !== 'on' && !flags.includes(f)))),
        '## Tests',
        'Only the registry checks ran before this opened. Press **Approve workflows to run** in the merge box to start the tests and the evidence job. A test that assumes one of these flags is off fails here: turn the flag off in that test, in this pull request.',
        '## Evidence',
        ...(routes.length ? [`Evidence routes: ${JSON.stringify(routes)}`] : []),
        '## After merging',
        '- [ ] The deploy and its smoke checks pass',
        "- [ ] Clear the saved pages each flag's comment in `astro/src/features/flags/states/` names, with the `purge-game-cache` workflow. A finished game's page is kept for a year; a change to the header needs `tags=league-flip`",
        '- [ ] Open each feature signed out',
    ].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- GitHub

const HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'GameOnPaper' };

/** Re-read the public branch directly at dispatch, bypassing the tab's five-minute
 * raw cache. A rerun can replace a card without changing its application commit. */
export async function publicationCurrent(index: EvidenceIndex | null, flags: string[]): Promise<boolean> {
    if (!index?.commit || !index.generated_at || !index.flags) return false;
    try {
        const response = await fetch(`${API}/contents/flag-evidence/index.json?ref=pr-previews`, {
            headers: { ...HEADERS, Accept: 'application/vnd.github.raw+json' },
            cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) return false;
        const fresh = await response.json() as EvidenceIndex;
        return fresh.commit === index.commit && fresh.generated_at === index.generated_at &&
            flags.every(flag => !!fresh.flags?.[flag] &&
                JSON.stringify(fresh.flags[flag]) === JSON.stringify(index.flags?.[flag]));
    } catch { return false; }
}

/**
 * Start the workflow. Null when GitHub took the request, else what went wrong; `unsure`: it may have started all the same.
 * The token goes in the header only: plain fetch, not a wrapper that records requests, and an error never quotes the request.
 */
export async function startPromotion(token: string, flags: string[], by: string, body: string): Promise<{ error: string; unsure?: true } | null> {
    const failed = (error: string) => ({ error });
    if (body.length > BODY_MAX) return failed('the votes and notes are too long for one pull request: choose fewer features');
    let r: Response;
    try {
        r = await fetch(`${API}/actions/workflows/${PROMOTE_WORKFLOW}/dispatches`, {
            method: 'POST', headers: { ...HEADERS, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref: 'main', inputs: { flags: flags.join(' '), requested_by: by, body } }), signal: AbortSignal.timeout(10_000),
        });
    } catch { return { error: 'GitHub did not answer, so the pull request may still be on its way: check the workflow runs before trying again', unsure: true }; }
    if (r.ok) return null;
    if (r.status === 401) return failed('GitHub refused the token (HTTP 401): it has expired or was revoked, so set GH_DISPATCH_TOKEN again');
    if (r.status === 403 || r.status === 404) return failed(`GitHub refused the request (HTTP ${r.status}): GH_DISPATCH_TOKEN needs Actions: read and write on this repository`);
    // a gateway's error can come after GitHub took the request
    if (r.status >= 500) return { error: `GitHub answered HTTP ${r.status}, so the pull request may still be on its way: check the workflow runs before trying again`, unsure: true };
    return failed(`GitHub answered HTTP ${r.status}, so nothing was started`);
}

/** Open promotion pull requests, flag -> number. Public metadata, kept a minute; null when it can't be read. */
export async function openPromotions(): Promise<Record<string, number> | null> {
    try {
        const open: Record<string, number> = {};
        const signal = AbortSignal.timeout(1500);
        // A full first page is not evidence of absence. Keep the API origin
        // fixed, even if GitHub supplies an unexpected pagination URL.
        for (let page = 1; page <= 5; page++) {
            const r = await fetch(API + '/pulls?state=open&per_page=100&page=' + page, {
                headers: HEADERS, signal, redirect: 'error', cf: { cacheEverything: true, cacheTtl: 60 },
            } as RequestInit);
            const prs = r.ok ? await r.json() : null;
            if (!Array.isArray(prs)) return null;
            for (const pr of prs) {
                // A fork can write any marker in its pull request.
                if (pr?.head?.repo?.full_name !== REPO || !pr.head.ref?.startsWith(promoteBranch)
                    || !Number.isSafeInteger(pr.number) || pr.number < 1) continue;
                for (const flag of MARKER.exec(pr.body ?? '')?.[1].split(' ') ?? []) {
                    if (flag) open[flag] = pr.number;
                }
            }
            if (!/\brel="next"/i.test(r.headers.get('link') ?? '')) return open;
        }
        return null; // incomplete list, the workflow still checks again
    } catch { return null; }
}

export const prUrl = (n: number) => `https://github.com/${REPO}/pull/${n}`;
