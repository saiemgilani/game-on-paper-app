// Approval votes on 'preview' flags (ACC-2026-0134; ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md
// §3-§5). The admin Flags tab (/admin/flags) joins the nightly evidence card (scripts/flag-evidence.mjs, published on
// pr-previews) with what people add here: gate clearances (E8), the caveat and backfill note (E9), votes and owner
// overrides. Everything here is GOP_ADMIN KV; nothing reads it to decide a flag's state, which stays features.ts.
//
// The rules (spec §3, owner answers 2026-12-03):
// - A named account (owner or reviewer) votes approve (with a spot-check line), abstain or block (with a reason), or
//   withdraws. One current vote per person per flag (`flagvote:<flag>:<user>`); a new one replaces it and every
//   version is kept in `flagvote-log:<flag>:<id>`.
// - A vote counts while the tab's digest equals the one it was cast on and it is under 14 days old. The tab's digest
//   is the card's `verdict_digest` (check statuses, PRs, method) plus the note's content and each cleared gate's time,
//   note and link, so a changed verdict, a new PR, a note edit or a gate change makes every vote stale. Staleness
//   dismisses approvals only: a block stands until withdrawn, replaced or overridden, and an override is for good. A card that is `incomplete` (a
//   check not measured) stales nothing: its votes are held and count again when a complete card matches them.
// - Approved = every blocking check passes (E1-E5, E8-E10; an E1 warn only with a known-lag caveat naming the producer
//   and the expected date), the owner approves, and no other person's block stands unless the owner overrode it in
//   writing. Reviewers are advisory unless they block; an owner block is a veto.
// - Approval only marks the flag ready to promote. The flip is a reviewed PR: the owner asks for it on the list
//   (utils/flagPromotion.ts) or opens it by hand, and merges it.
//
// Each vote also stores the card's `verdict_digest` as `card_digest`: the ready-to-proof emails
// (utils/flagReadyNotify.ts) go quiet for a flag once someone has a current vote on its card's digest, or while a block stands.

import { servesBuild } from '../../scripts/lib/evidence-coverage.mjs';
import { currentVoteTime, evidenceTime, voteLifetime } from '../../scripts/lib/evidence-verdict.mjs';
import { env } from 'cloudflare:workers';
import type { AdminUser } from './adminSession';

/** where the nightly flag-evidence job publishes (the pr-previews branch; .github/workflows/flag-evidence.yml) */
export const EVIDENCE_BASE = 'https://raw.githubusercontent.com/saiemgilani/game-on-paper-app/pr-previews/flag-evidence/';
export const CARD_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const LIMITS = { reason: 500, spotcheck: 500, note: 4000, gateNote: 500, link: 500, backfill: 20, item: 200, producer: 100 } as const;

const DECISIONS = ['approve', 'abstain', 'block', 'withdraw'] as const;
export type Decision = (typeof DECISIONS)[number];
/** the checks a card carries from the nightly job; E7 (feedback), E8 (gates) and E9 (notes) are joined in here */
const BLOCKING_AUTOMATED = ['E1', 'E2', 'E3', 'E4'] as const;
const KNOWN_STATES: readonly string[] = ['passing', 'failing', 'incomplete'];
/** E3 and E4 warn are shown, not blocking (spec §2.2); E1 warn needs a known-lag caveat; E2 has no warn */
const KNOWN_STATUSES: readonly string[] = ['pass', 'warn', 'fail', 'n/a'];

export const voteKey = (flag: string, user: string) => `flagvote:${flag}:${user}`;
const votePrefix = (flag: string) => `flagvote:${flag}:`;
/** the append-only history, per flag, newest first in key order (see logId) */
const logKey = (flag: string, id: string) => `flagvote-log:${flag}:${id}`;
export const overrideKey = (flag: string, user: string) => `flagoverride:${flag}:${user}`;
const overridePrefix = (flag: string) => `flagoverride:${flag}:`;
export const gateKey = (flag: string, gate: string) => `flaggate:${flag}:${gate}`;
export const noteKey = (flag: string) => `flagnote:${flag}`;
export const noteRevKey = (flag: string, rev: number) => `flagnote:${flag}:${rev}`;

/** what the vote was cast on, kept so a stale vote can say what changed */
export interface VoteBasis { statuses: Record<string, string | null>; prs: number[]; noteRev: number; gates: Record<string, string | boolean> }
export interface Vote {
    flag: string; user: string; name: string; role: string; decision: Decision;
    reason: string; spotcheck: string;
    /** the tab's digest (card + note revision + gates) */
    digest: string;
    /** the card's verdict_digest: what the ready-to-proof emails compare */
    card_digest: string;
    ts: string; basis: VoteBasis;
    /** unique per cast vote: an override names the block it lifts by this (votes before it had none) */
    id?: string;
}
/** `block_id` names the block it lifts; `block_ts` is the fallback for a block cast before votes had ids */
export interface Override { flag: string; user: string; by: string; reason: string; block_ts: string; block_id?: string; ts: string }
export interface Gate { cleared: boolean; note: string; link: string; by: string; ts: string }
interface BackfillItem { item: string; when: 'before' | 'after'; done: boolean }
export interface Note { rev: number; text: string; lag: { producer: string; expected: string } | null; backfill: BackfillItem[]; by: string; ts: string }

/** the parts of a published card the tab reads (scripts/flag-evidence.mjs writeCards) */
export interface Card {
    flag: string; commit?: string; servedVersions?: Record<string, string[]>; generated_at: string; method?: string; method_note?: string; summary?: string | null;
    manifest?: { privateShots?: true; viewer?: 'plus'; leagues?: string[]; routes?: string[]; reads?: string[]; sources?: string[]; gates?: string[]; todo?: string };
    checks: Record<string, { status?: string | null; reason?: string; [k: string]: unknown }>;
    automated_state: 'passing' | 'failing' | 'incomplete' | string;
    verdict_digest: string;
}
/** an index.json entry: the same facts without the per-check detail */
export interface IndexEntry {
    commit?: string; manifestDigest?: string; servedVersions?: Record<string, string[]>;
    generated_at?: string; method?: string; summary?: string | null; routes?: string[];
    automated_state?: string; statuses?: Record<string, string | null>; verdict_digest?: string;
}

export const canVote = (u: AdminUser | undefined): boolean => !!u && (u.role === 'owner' || u.role === 'reviewer');
export const isOwner = (u: AdminUser | undefined) => u?.role === 'owner';

async function sha256(s: string): Promise<string> {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Informational only. Keep the voting digest and approval rules independent of job timing.
export async function evidenceRevision(entry: IndexEntry | undefined, manifest: unknown, latest?: string, deployed?: string): Promise<string> {
    if (!entry || typeof entry.verdict_digest !== 'string') return 'Missing';
    if (entry.manifestDigest && entry.manifestDigest !== await sha256(JSON.stringify(manifest ?? null))) return 'Inputs changed';
    if (!entry.manifestDigest || !entry.commit || typeof entry.commit !== 'string') return 'Unverified';
    if (entry.method === 'production-preview') {
        const observed = entry.servedVersions;
        if (!observed || !Array.isArray(entry.routes) || !entry.routes.length || entry.routes.some(r =>
            typeof r !== 'string' || !Array.isArray(observed[r]) || !observed[r].length ||
            observed[r].some(v => typeof v !== 'string' || !/^[a-f0-9]{40}-[0-9]+$/.test(v)))) return 'Unverified';
        const versions = new Set(entry.routes.flatMap(r => observed[r]));
        if (versions.size !== 1) return 'Mixed deployment';
        // Match the promotion gate even when duplicate observations all name the same build.
        if (!servesBuild(entry, [...versions][0])) return 'Unverified';
        if (deployed && !versions.has(deployed)) return 'Earlier deployment';
        if (![...versions][0].startsWith(entry.commit + '-')) return 'Different revision';
    }
    return latest && entry.commit !== latest ? 'Different revision' : '';
}

export const EVIDENCE_WORKFLOW = 'https://github.com/saiemgilani/game-on-paper-app/actions/workflows/flag-evidence.yml';

export async function evidenceQueue(): Promise<string> {
    // Read only public run metadata, concurrently with the cached index. A failed
    // status request must never prevent owners from opening the Flags tab.
    try {
        const response = await fetch('https://api.github.com/repos/saiemgilani/game-on-paper-app/actions/workflows/flag-evidence.yml/runs?per_page=100', {
            headers: { 'User-Agent': 'GameOnPaper' }, signal: AbortSignal.timeout(1500),
            cf: { cacheEverything: true, cacheTtl: 60 },
        } as RequestInit);
        if (!response.ok) return `Queue unknown (GitHub HTTP ${response.status})`;
        const body = await response.json() as { workflow_runs?: { status: string }[] };
        if (!Array.isArray(body.workflow_runs)) return 'Queue unknown (invalid response)';
        const active = body.workflow_runs.some(r => r.status === 'in_progress');
        const pending = body.workflow_runs.some(r => ['pending', 'waiting', 'queued', 'requested'].includes(r.status));
        return active && pending ? 'Running and queued' : pending ? 'Queued' : active ? 'Running' : 'No active run reported';
    } catch { return 'Queue unknown (request failed)'; }
}

/** the card's gates (manifest order) with whether each is cleared */
export const gateStates = (gates: string[], stored: Record<string, Gate | null>): Record<string, boolean> =>
    Object.fromEntries(gates.map((g) => [g, stored[g]?.cleared === true]));

/**
 * What the digest hashes per gate: when it was cleared, or false. A gate cleared again with a different note or link
 * changes the digest, so an approval never silently rests on gate evidence that was replaced under it.
 */
export const gateStamps = (gates: string[], stored: Record<string, Gate | null>): Record<string, string | false> =>
    Object.fromEntries(gates.map((g) => { const r = stored[g]; return [g, r?.cleared === true ? JSON.stringify([r.ts, r.note, r.link]) : false]; }));

/**
 * What the digest hashes for the note: its content, not its revision number. Two saves from the same revision inside
 * KV's read window can both land as the same rev, and an approval must still go stale when the text under it changes.
 */
export const noteStamp = (n: Pick<Note, 'text' | 'lag' | 'backfill'> | null): string | null =>
    n ? JSON.stringify([n.text, n.lag ?? null, n.backfill]) : null;

/** The tab's digest: the card's own plus what people changed here (the note, gates). Sorted keys, so stable. */
export function tabDigest(cardDigest: string, note: string | null, gates: Record<string, string | boolean>): Promise<string> {
    const g = Object.fromEntries(Object.keys(gates).sort().map((k) => [k, gates[k]]));
    return sha256(JSON.stringify({ card: cardDigest, note, gates: g }));
}

const ageMs = (iso: string | undefined, now: number) => now - evidenceTime(iso);

// One E10 verdict for the detail badge and the promotion blockers.
export function cardAge(iso: string, now: number) {
    const ms = ageMs(iso, now);
    if (!Number.isFinite(ms)) return { hours: null, blocker: 'E10: invalid card timestamp' };
    if (ms < 0) return { hours: null, blocker: 'E10: the card timestamp is in the future' };
    return { hours: Math.round(ms / 3_600_000), blocker: ms > CARD_MAX_AGE_MS ? 'E10: the card is older than 48 h' : null };
}

/** current: counts; stale: the evidence changed or 14 days passed; held: the card is incomplete, so it waits */
export type VoteStatus = 'current' | 'stale' | 'held';
export function voteStatus(v: Vote, digest: string, cardState: string | undefined, now: number): VoteStatus {
    if (v.decision === 'withdraw') return 'stale';
    if (typeof v.ts !== 'string' || !currentVoteTime(v.ts, now)) return 'stale';
    if (cardState === 'incomplete' || !cardState) return 'held';
    return v.digest === digest ? 'current' : 'stale';
}

/** what moved since the vote, for the greyed-out stale vote */
export function whatChanged(v: Vote, now: VoteBasis, nowMs: number): string[] {
    const out: string[] = [];
    const age = ageMs(v.ts, nowMs);
    if (!Number.isFinite(age)) out.push('invalid vote timestamp');
    else if (age < 0) out.push('vote timestamp in the future');
    else if (age > voteLifetime) out.push('over 14 days old');
    const b = v.basis ?? { statuses: {}, prs: [], noteRev: 0, gates: {} };
    for (const k of new Set([...Object.keys(b.statuses), ...Object.keys(now.statuses)])) {
        if ((b.statuses[k] ?? null) !== (now.statuses[k] ?? null)) out.push(`${k} ${b.statuses[k] ?? 'none'} -> ${now.statuses[k] ?? 'none'}`);
    }
    const newPrs = now.prs.filter((p) => !b.prs.includes(p));
    if (newPrs.length) out.push(`new PR ${newPrs.map((p) => `#${p}`).join(', ')}`);
    if (b.noteRev !== now.noteRev) out.push(`note rev ${b.noteRev} -> ${now.noteRev}`);
    for (const g of new Set([...Object.keys(b.gates), ...Object.keys(now.gates)])) {
        const was = b.gates[g], is = now.gates[g];
        if (!!was !== !!is) out.push(`gate ${g} ${is ? 'cleared' : 'reopened'}`);
        // a vote from before gates were stamped recorded true: only a stamp against a stamp is a real re-clear
        else if (typeof was === 'string' && typeof is === 'string' && was !== is) out.push(`gate ${g} cleared again`);
    }
    if (!out.length) out.push('the evidence card changed');
    return out;
}

/**
 * Why the checks do not let the flag be approved yet (empty = they do): the automated checks (E1-E5 via
 * automated_state), E1 warn without a known-lag caveat, E10 freshness, every manifest gate cleared (E8), and every
 * `before` backfill item done (E9).
 */
export function checkBlockers(card: Pick<Card, 'automated_state' | 'checks' | 'generated_at'> | null,
                              gates: Record<string, boolean>, note: Note | null, now: number): string[] {
    if (!card) return ['no evidence card yet'];
    const out: string[] = [];
    if (!KNOWN_STATES.includes(card.automated_state)) out.push(`evidence state not recognised: ${String(card.automated_state)}`);
    // the nightly job's statuses; anything else (or none) is a check that was not measured
    // n/a is a real outcome only for E1 (a flag with no data reads); E2-E4 always have routes, so n/a there is unmeasured
    for (const k of BLOCKING_AUTOMATED) {
        const st = card.checks[k]?.status as string;
        if (!KNOWN_STATUSES.includes(st) || (st === 'n/a' && k !== 'E1')) out.push(`${k} not measured`);
    }
    // E2 has no warn in the spec (pass or fail, and it blocks): a warn there is not a pass
    if (card.checks.E2?.status === 'warn') out.push('E2 warn: the live check must pass');
    if (card.automated_state === 'incomplete') out.push('evidence incomplete (a check was not measured or a screenshot is missing)');
    for (const k of BLOCKING_AUTOMATED) if (card.checks[k]?.status === 'fail') out.push(`${k} failing${card.checks[k]?.reason ? `: ${card.checks[k].reason}` : ''}`);
    if (card.automated_state === 'failing' && !out.some((s) => / failing/.test(s))) out.push('the automated checks are failing');
    if (card.checks.E1?.status === 'warn') {
        if (!(note?.lag?.producer && note.lag.expected)) out.push('E1 warn: a known-lag caveat naming the producer and the expected date is required');
        // a lag past its expected date is no longer a known lag
        else if (note.lag.expected < new Date(now).toISOString().slice(0, 10)) out.push(`E1 warn: the known-lag date ${note.lag.expected} has passed; update the caveat`);
    }
    const { blocker } = cardAge(card.generated_at, now);
    if (blocker) out.push(blocker);
    for (const [g, cleared] of Object.entries(gates)) if (!cleared) out.push(`E8: gate ${g} not cleared`);
    for (const b of note?.backfill ?? []) if (b.when === 'before' && !b.done) out.push(`E9: backfill before promotion: ${b.item}`);
    return out;
}

type FlagState = 'incomplete' | 'failing' | 'ready for votes' | 'approved';
export interface Tally {
    state: FlagState;
    blockers: string[];
    /** why it is not approved beyond the checks: the owner's approval, open blocks */
    waiting: string[];
    votes: (Vote & { status: VoteStatus; override?: Override })[];
    ownerApproved: boolean;
    openBlocks: Vote[];
}

/**
 * The outcome for one flag. `owner` is the account that currently holds the owner role (ADMIN_ACCOUNTS); with none
 * known, the role a vote was cast with decides.
 */
export function tally(o: {
    card: Pick<Card, 'automated_state' | 'checks' | 'generated_at'> | null; digest: string; gates: Record<string, boolean>;
    note: Note | null; votes: Vote[]; overrides: Override[]; owner: string | null; now: number;
}): Tally {
    const blockers = checkBlockers(o.card, o.gates, o.note, o.now);
    const isOwnerVote = (v: Vote) => (o.owner ? v.user === o.owner : v.role === 'owner');
    const votes = o.votes.map((v) => {
        const status = voteStatus(v, o.digest, o.card?.automated_state, o.now);
        const ov = o.overrides.find((x) => x.user === v.user && (x.block_id ? x.block_id === v.id : x.block_ts === v.ts));
        return { ...v, status, ...(ov && v.decision === 'block' && !isOwnerVote(v) ? { override: ov } : {}) };
    });
    const current = votes.filter((v) => v.status === 'current');
    const ownerApproved = current.some((v) => isOwnerVote(v) && v.decision === 'approve');
    // Staleness dismisses approvals only. A block stands until its author withdraws or replaces it, or the owner
    // overrides it in writing (spec §3): a note save, a gate change or 14 days never lift one silently.
    const openBlocks = votes.filter((v) => v.decision === 'block' && !v.override);
    const waiting = [
        ...(ownerApproved ? [] : ['the owner has not approved this evidence']),
        ...openBlocks.map((v) => `block by ${v.name}${v.status === 'current' ? '' : ' (cast on older evidence; it stands until withdrawn or overridden)'}: ${v.reason}`),
    ];
    const automatedFail = o.card?.automated_state === 'failing' || blockers.some((b) => b.startsWith('E10'));
    const state: FlagState = !o.card || o.card.automated_state === 'incomplete' ? 'incomplete'
        : automatedFail ? 'failing'
            : blockers.length === 0 && waiting.length === 0 ? 'approved' : 'ready for votes';
    return { state, blockers, waiting, votes, ownerApproved, openBlocks };
}

export function basisOf(card: Card, gates: Record<string, string | boolean>, note: Note | null): VoteBasis {
    const prs = Array.isArray(card.checks.E6?.prs) ? (card.checks.E6.prs as unknown[]).filter((p): p is number => typeof p === 'number') : [];
    return {
        statuses: Object.fromEntries(Object.entries(card.checks).map(([k, c]) => [k, c?.status ?? null])),
        prs, noteRev: note?.rev ?? 0, gates,
    };
}

/** an index entry read as a card without per-check detail (the list page reads only the index) */
export const cardFromIndex = (e: IndexEntry | undefined): Pick<Card, 'automated_state' | 'checks' | 'generated_at' | 'verdict_digest'> | null =>
    e && typeof e.verdict_digest === 'string' ? {
        automated_state: e.automated_state ?? 'incomplete', generated_at: e.generated_at ?? '', verdict_digest: e.verdict_digest,
        checks: Object.fromEntries(Object.entries(e.statuses ?? {}).map(([k, s]) => [k, { status: s }])),
    } : null;

/** a feedback entry's PR references in this repo (GOP#568, game-on-paper-app#568, or the PR's URL) */
export const gopPrNumbers = (refs: string[]): number[] => refs.flatMap((r) => {
    const m = /^(?:GOP|game-on-paper-app)#(\d+)$/i.exec(r) ?? /github\.com\/saiemgilani\/game-on-paper-app\/pull\/(\d+)/i.exec(r);
    return m ? [Number(m[1])] : [];
});

/** E7: feedback that links one of the flag's PRs or was sent from one of its routes; open items first */
export function feedbackForFlag<T extends { prs: string[]; page: string; status: string; created_at: string }>(
    entries: T[], prs: number[], routes: string[], open: readonly string[]): T[] {
    const paths = new Set(routes.map((r) => { try { return new URL(r, 'https://x').pathname; } catch { return r; } }));
    const hit = entries.filter((e) => gopPrNumbers(e.prs).some((n) => prs.includes(n))
        || (() => { try { return !!e.page && paths.has(new URL(e.page).pathname); } catch { return false; } })());
    const isOpen = (e: T) => open.includes(e.status);
    return hit.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.created_at.localeCompare(a.created_at));
}

// ---------------------------------------------------------------- input checks (the API's bodies)

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max).toWellFormed() : '');
const isHttps = (s: string) => { try { return new URL(s).protocol === 'https:'; } catch { return false; } };

export function parseVote(b: Record<string, unknown>): { decision: Decision; reason: string; spotcheck: string } | string {
    const decision = b.decision as Decision;
    if (!DECISIONS.includes(decision)) return `decision must be one of ${DECISIONS.join(', ')}`;
    const reason = str(b.reason, LIMITS.reason);
    const spotcheck = str(b.spotcheck, LIMITS.spotcheck);
    if (decision === 'approve' && !spotcheck) return 'an approve needs a spot-check line: what you compared, against which source, how many';
    if ((decision === 'abstain' || decision === 'block') && !reason) return `a${decision === 'abstain' ? 'n abstain' : ' block'} needs a reason`;
    return { decision, reason: decision === 'approve' ? '' : reason, spotcheck: decision === 'approve' ? spotcheck : '' };
}

export function parseGate(b: Record<string, unknown>, gates: string[]): { gate: string; cleared: boolean; note: string; link: string } | string {
    const gate = str(b.gate, 60);
    if (!gates.includes(gate)) return `gate must be one of this flag's gates: ${gates.join(', ') || 'none'}`;
    if (typeof b.cleared !== 'boolean') return 'cleared must be true or false';
    const cleared = b.cleared;
    const note = str(b.note, LIMITS.gateNote);
    const link = str(b.link, LIMITS.link);
    if (cleared && !note) return 'clearing a gate needs a note: what was checked';
    if (link && !isHttps(link)) return 'link must be an https URL';
    return { gate, cleared, note, link };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** a real calendar day: Date.parse would roll 2026-02-31 over into March */
const isCalendarDay = (s: string) => ISO_DAY.test(s) && !Number.isNaN(Date.parse(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export function parseNote(b: Record<string, unknown>): Omit<Note, 'rev' | 'by' | 'ts'> | string {
    const text = str(b.text, LIMITS.note);
    let lag: Note['lag'] = null;
    if (b.lag && typeof b.lag === 'object') {
        const l = b.lag as Record<string, unknown>;
        const producer = str(l.producer, LIMITS.producer);
        const expected = str(l.expected, 20);
        if (producer || expected) {
            if (!producer || !isCalendarDay(expected)) return 'a known-lag caveat needs the producer and the expected date (YYYY-MM-DD)';
            lag = { producer, expected };
        }
    }
    const raw = Array.isArray(b.backfill) ? b.backfill : [];
    if (raw.length > 200) return `at most ${LIMITS.backfill} backfill items`;
    const backfill: BackfillItem[] = [];
    for (const r of raw) {
        const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const item = str(x.item, LIMITS.item);
        if (!item) continue;
        if (x.when !== 'before' && x.when !== 'after') return 'each backfill item is before or after promotion';
        backfill.push({ item, when: x.when, done: x.done === true });
    }
    // counted after blank rows are dropped: the editor always sends one blank row to add an item
    if (backfill.length > LIMITS.backfill) return `at most ${LIMITS.backfill} backfill items`;
    return { text, lag, backfill };
}

// ---------------------------------------------------------------- the store

/** optional until the owner binds it (wrangler.jsonc): the pages say so instead of failing */
export const adminStore = (): KVNamespace | undefined => (env as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN;
// ponytail: KV's lowest read cacheTtl. A vote can take up to a minute to show in another location (spec §4), and a read
// right after a write may still be served the old value for up to 30 s, as in the feedback tracker: two note edits
// that close may both save as the same rev (each edit's full text is in the log, so none is lost). A Durable Object
// per flag closes it, if that ever matters.
const READ = { type: 'json', cacheTtl: 30 } as const;

async function listNames(kv: KVNamespace, prefix: string): Promise<string[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await kv.list({ prefix, cursor });
        names.push(...page.keys.map((k) => k.name));
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return names;
}

const getAll = async <T>(kv: KVNamespace, names: string[]) =>
    (await Promise.all(names.map((n) => kv.get<T>(n, READ)))).filter((x): x is Awaited<T> & {} => x !== null);

export interface FlagStore { votes: Vote[]; overrides: Override[]; gates: Record<string, Gate | null>; note: Note | null }

/** one flag's votes, overrides, gates and note */
export async function readFlag(kv: KVNamespace, flag: string, gates: string[]): Promise<FlagStore> {
    const [votes, overrides, gateVals, note] = await Promise.all([
        listNames(kv, votePrefix(flag)).then((n) => getAll<Vote>(kv, n)),
        listNames(kv, overridePrefix(flag)).then((n) => getAll<Override>(kv, n)),
        Promise.all(gates.map((g) => kv.get<Gate>(gateKey(flag, g), READ))),
        kv.get<Note>(noteKey(flag), READ),
    ]);
    return { votes, overrides, gates: Object.fromEntries(gates.map((g, i) => [g, gateVals[i]])), note };
}

/**
 * Every flag's store at once, for the list. ponytail: two prefix lists and a get per key, plus a note and gate get per
 * flag: about a hundred reads for 80 flags; an index key if the list gets slow.
 */
export async function readAll(kv: KVNamespace, flags: { flag: string; gates: string[] }[]): Promise<Record<string, FlagStore>> {
    const [votes, overrides] = await Promise.all([
        listNames(kv, 'flagvote:').then((n) => getAll<Vote>(kv, n)),
        listNames(kv, 'flagoverride:').then((n) => getAll<Override>(kv, n)),
    ]);
    const rows = await Promise.all(flags.map(async ({ flag, gates }) => {
        const [gateVals, note] = await Promise.all([
            Promise.all(gates.map((g) => kv.get<Gate>(gateKey(flag, g), READ))),
            kv.get<Note>(noteKey(flag), READ),
        ]);
        return [flag, {
            votes: votes.filter((v) => v.flag === flag), overrides: overrides.filter((x) => x.flag === flag),
            gates: Object.fromEntries(gates.map((g, i) => [g, gateVals[i]])), note,
        }] as const;
    }));
    return Object.fromEntries(rows);
}

/** newest first in key order: an inverted time in base 36, then 8 random hex (unique within a millisecond) */
function logId(now = Date.now()): string {
    const r = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${(9_999_999_999_999 - now).toString(36).padStart(9, '0')}-${r}`;
}

/** an entry in the append-only history; `mirrored` stays false until the sdv-db mirror exists (spec §4) */
type LogBase = { kind: 'vote' | 'override' | 'gate' | 'note' | 'promote'; flag: string; actor: string; ts: string };
export type LogEntry = LogBase & { mirrored: false } & Record<string, unknown>;
export const appendLog = (kv: KVNamespace, e: LogBase & Record<string, unknown>) =>
    kv.put(logKey(e.flag, logId(Date.parse(e.ts))), JSON.stringify({ ...e, mirrored: false }));

/** a flag's newest `max` history entries: one list page of that flag's prefix, a get per entry */
export async function readLog(kv: KVNamespace, flag: string, max = 50): Promise<LogEntry[]> {
    const page = await kv.list({ prefix: `flagvote-log:${flag}:`, limit: max });
    return getAll<LogEntry>(kv, page.keys.map((k) => k.name));
}

// ---------------------------------------------------------------- the published evidence

const FLAG_NAME = /^[a-z0-9][a-z0-9-]{0,60}$/;
/** the published index and cards, through the Worker's cache for 5 minutes (spec §2.1); null when unreadable */
async function fetchJson<T>(path: string): Promise<T | null> {
    try {
        const r = await fetch(EVIDENCE_BASE + path, { cf: { cacheTtl: 300, cacheEverything: true } } as RequestInit);
        return r.ok ? (await r.json()) as T : null;
    } catch { return null; }
}
export interface EvidenceIndex {
    commit?: string;
    generated_at?: string;
    method?: string;
    previewFlags?: string[];
    flags?: Record<string, IndexEntry>;
    lastFullProduction?: { build?: string; generated_at?: string };
}
export const loadIndex = () => fetchJson<EvidenceIndex>('index.json');
/** a card, or null when it is not one: the pages read `checks` and the digest without re-checking their shape */
export async function loadCard(flag: string): Promise<Card | null> {
    if (!FLAG_NAME.test(flag)) return null;
    const c = await fetchJson<Card>(`${flag}/evidence.json`);
    if (!c || typeof c !== 'object' || typeof c.verdict_digest !== 'string') return null;
    const checks = c.checks && typeof c.checks === 'object' && !Array.isArray(c.checks) ? c.checks : {};
    return { ...c, checks, generated_at: typeof c.generated_at === 'string' ? c.generated_at : '' };
}

/** writes per account per window: the voters are a few named people, so this only stops a runaway script */
export const WRITE_LIMIT = { perWindow: 30, windowS: 600 } as const;
export const writeRateKey = (user: string, nowS: number) => `flagvote-rate:${user}:${Math.floor(nowS / WRITE_LIMIT.windowS)}`;
