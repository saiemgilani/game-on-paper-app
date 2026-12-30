import { flagSource } from '../scripts/lib/flag-sources.mjs';
// "Ready to proof" emails (ACC-2026-0143): utils/flagReadyNotify.ts and resources/flagReadyNotify.ts, run against the
// evidence index and the slate-sorts and nba cards the nightly job published on 2026-12-04 (fixtures/flag-evidence/). The runs
// use fixed flag states (PINNED: every flag on the index in preview except season-target-tree, which stands in for a
// flag turned on after its card was made), so a later promotion never moves these tests; one test reads the FLAGS this
// tree deploys.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
afterEach(() => { vi.restoreAllMocks(); });
import { flagSummary } from '../scripts/lib/flag-evidence-checks.mjs';
import { runFlagReadyNotify } from '../src/resources/flagReadyNotify';
import { pbkdf2, type AdminAccount } from '../src/utils/adminSession';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { FLAGS, type FeatureState } from '../src/utils/features';
import {
    backingOff, BASELINE_KEY, briefSummary, composeReadyEmail, DIGESTS_KEPT, downKey, FAILED_BACKOFF_MS, FAILED_KEPT_S, FLAG_EVIDENCE_BASE, flagNotifyDue, flagNotifyLog, hasCurrentVote, MAX_EMAILS_PER_RUN, notifyKey,
    NO_REVIEWERS, parseReviewerEmails, withUiReviewers, PENDING_TTL_S, pendingKey, previewFlags, previewShots, reviewShots, previewUrl, readyFlags, readyIdempotencyKey, VOTE_STALE_MS, voteKeyPrefix, type EvidenceIndex,
} from '../src/utils/flagReadyNotify';

const INDEX: EvidenceIndex = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/flag-evidence/index-2026-12-04.json.gz', import.meta.url))).toString());
const CARD = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
const NBA_CARD = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/nba-2026-12-04.json', import.meta.url), 'utf8'));
const FEATURES_SRC = flagSource();
const ORIGIN = 'https://gameonpaper.com';
const PINNED = Object.fromEntries(Object.keys(INDEX.flags!).map((f) => [f, f === 'season-target-tree' ? 'on' : 'preview'])) as Record<string, FeatureState>;
const SLATE = INDEX.flags!['slate-sorts'];
const DIGEST = SLATE.verdict_digest!;

let ACCOUNTS: AdminAccount[];
let ACCOUNTS_RAW: string;
beforeAll(async () => {
    const make = async (u: string, name: string, role: 'owner' | 'reviewer'): Promise<AdminAccount> => {
        const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
        return { u, name, role, salt, hash: await pbkdf2('pw-' + u, salt, 100_000), iter: 100_000 };
    };
    ACCOUNTS = [await make('jack', 'Jack', 'reviewer'), await make('saiem', 'Saiem', 'owner'), await make('akshay', 'Akshay', 'reviewer'),
        await make('dana', 'Dana', 'reviewer')];
    ACCOUNTS_RAW = JSON.stringify(ACCOUNTS);
});
const EMAILS = JSON.stringify({ saiem: 'owner@example.com', jack: 'Jack@Example.com ', akshay: 'akshay@example.com' });
const FOUR = JSON.stringify({ saiem: 'owner@example.com', jack: 'jack@example.com', akshay: 'akshay@example.com', dana: 'dana@example.com' });

/**
 * An in-memory KV. `failWrite(key, n)` throws on a key's n-th write attempt (1-based), as a KV error or a 429 would;
 * `page` is how many keys a list returns before handing back a cursor. It holds an empty baseline (every ready flag
 * is new) unless `baseline: false` leaves it out, as before the first run with reviewers.
 */
function fakeKv(o: { failWrite?: (k: string, n: number) => boolean; page?: number; baseline?: false } = {}) {
    const m = new Map<string, string>();
    if (o.baseline !== false) m.set(BASELINE_KEY, JSON.stringify({ at: '2026-12-05T03:25:00.000Z', flags: {} }));
    const tries = new Map<string, number>();
    const attempt = (k: string) => {
        const n = (tries.get(k) ?? 0) + 1; tries.set(k, n);
        if (o.failWrite?.(k, n)) throw new Error('KV write failed (429)');
        kv.writes.push({ k, t: Date.now() });
    };
    const kv = {
        m,
        lists: 0,
        /** every write that landed, with its time, for KV's one-write-a-second-per-key limit */
        writes: [] as { k: string; t: number }[],
        /** each key's last put options (expirationTtl) */
        opts: new Map<string, unknown>(),
        async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; },
        async put(k: string, v: string, opt?: unknown) { attempt(k); m.set(k, v); if (opt) kv.opts.set(k, opt); },
        async delete(k: string) { attempt(k); m.delete(k); },
        async list({ prefix, limit, cursor }: { prefix: string; limit?: number; cursor?: string }) {
            kv.lists++;
            const all = [...m.keys()].filter((k) => k.startsWith(prefix));
            const from = cursor ? Number(cursor) : 0;
            const to = from + Math.min(limit ?? 1000, o.page ?? 1000);
            const done = to >= all.length;
            return { keys: all.slice(from, to).map((name) => ({ name })), list_complete: done, ...(done ? {} : { cursor: String(to) }) };
        },
    };
    return kv;
}

/**
 * Serves an index (the published one by default) and the slate-sorts and nba cards, each carrying the index's digest
 * for it (a later run's card), unless `cards` says what to serve; any other card is a 404, as a pruned one is.
 */
function fakeFetch(index: EvidenceIndex = INDEX, cards?: Record<string, unknown>) {
    const urls: string[] = [];
    const real: Record<string, any> = { 'slate-sorts': CARD, nba: NBA_CARD };
    const card = (f: string) => cards ? cards[f]
        : real[f] && { ...real[f], generated_at: index.flags?.[f]?.generated_at, verdict_digest: index.flags?.[f]?.verdict_digest ?? real[f].verdict_digest };
    const fn = (async (url: string) => {
        urls.push(String(url));
        if (url === `${FLAG_EVIDENCE_BASE}index.json`) return new Response(JSON.stringify(index));
        const m = String(url).match(/flag-evidence\/([a-z0-9-]+)\/evidence\.json$/);
        const body = m && card(m[1]);
        return body ? new Response(JSON.stringify(body)) : new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    return Object.assign(fn, { urls });
}

function mailbox(fail: (to: string) => boolean = () => false) {
    const sent: { to: string; subject: string; text: string; replyTo?: string; idempotencyKey?: string }[] = [];
    const tried: string[] = [];
    const send = async (m: (typeof sent)[number]) => { tried.push(m.to); if (fail(m.to)) return false; sent.push(m); return true; };
    return { sent, tried, send };
}

/** an index holding only these flags' entries from the published one, with any field overridden */
const indexOf = (entries: Record<string, Partial<typeof SLATE>>): EvidenceIndex =>
    ({ flags: Object.fromEntries(Object.entries(entries).map(([f, e]) => [f, { ...(INDEX.flags![f] ?? SLATE), ...e }])) });

describe('who gets mail', () => {
    test('named accounts with an address only, owner first, addresses lowercased', () => {
        const r = parseReviewerEmails(JSON.stringify({ jack: ' Jack@Example.com', saiem: 'owner@example.com', ghost: 'g@example.com', akshay: 'not-an-address' }), ACCOUNTS);
        expect(r.reviewers.map((x) => [x.user, x.email, x.role])).toEqual([['saiem', 'owner@example.com', 'owner'], ['jack', 'jack@example.com', 'reviewer']]);
        expect(r.ignored.sort()).toEqual(['akshay', 'ghost']);
        // ignored is logged: a key that is not an account name (an address pasted as a key) is never listed as is
        const pasted = parseReviewerEmails(JSON.stringify({ 'private.person@example.com': 'jack', Jack: 'jack@example.com', saiem: 'owner@example.com' }), ACCOUNTS);
        expect(pasted.ignored).toEqual(['(not an account name)', '(not an account name)']);
        expect(JSON.stringify(pasted)).not.toContain('private.person');
        expect(r.error).toBeUndefined();
    });
    test('unset is nobody; a malformed secret is an error that names no address', () => {
        expect(parseReviewerEmails(undefined, ACCOUNTS)).toEqual({ reviewers: [], ignored: [] });
        expect(parseReviewerEmails('  ', ACCOUNTS)).toEqual({ reviewers: [], ignored: [] });
        expect(parseReviewerEmails('{"saiem":', ACCOUNTS).error).toBe('FLAG_REVIEW_EMAILS is not valid JSON');
        expect(parseReviewerEmails('["owner@example.com"]', ACCOUNTS).error).toMatch(/JSON object/);
        expect(parseReviewerEmails('["owner@example.com"]', ACCOUNTS).error).not.toContain('@');
    });
});

describe('which flags are ready', () => {
    test('a passing card of a flag still in preview, in the index order', () => {
        const ready = readyFlags(INDEX, PINNED);
        const passing = Object.entries(INDEX.flags!).filter(([, e]) => e.automated_state === 'passing').map(([f]) => f);
        expect(passing.length).toBe(49);
        expect(ready.map((r) => r.flag)).toEqual(passing.filter((f) => f !== 'season-target-tree'));
        for (const r of ready) expect(r.digest).toBe(INDEX.flags![r.flag].verdict_digest);
    });
    test("a flag the deployed FLAGS turned on since its card was made is not ready (season-target-tree, #646)", () => {
        expect(INDEX.flags!['season-target-tree'].automated_state).toBe('passing');
        expect(FLAGS['season-target-tree']).toBe('on');
        expect(readyFlags(INDEX, FLAGS).map((r) => r.flag)).not.toContain('season-target-tree');
    });
    test('failing, incomplete and malformed cards are not ready', () => {
        const all = Object.fromEntries(Object.keys(INDEX.flags!).map((f) => [f, 'preview'])) as Record<string, FeatureState>;
        expect([...new Set(readyFlags(INDEX, all).map((r) => INDEX.flags![r.flag].automated_state))]).toEqual(['passing']);
        expect(readyFlags(indexOf({ 'slate-sorts': { verdict_digest: 'abc' } }), PINNED)).toEqual([]);
        expect(readyFlags(null, PINNED)).toEqual([]);
    });
    test('a vote counts only on the evidence it was cast on, as a verdict, for 14 days', () => {
        const now = Date.UTC(2026, 11, 5);
        expect(hasCurrentVote([{ decision: 'approve', digest: DIGEST, ts: now }], DIGEST, now)).toBe(true);
        for (const ts of [now + 1, new Date(now + 1).toISOString(), '2026-12-05']) {
            expect(hasCurrentVote([{ decision: 'approve', digest: DIGEST, ts }], DIGEST, now)).toBe(false);
            expect(hasCurrentVote([{ decision: 'block', digest: DIGEST, ts }], DIGEST, now)).toBe(true);
        }
        // a vote with no readable ts has an unknown age, so it is not current
        expect(hasCurrentVote([{ decision: 'approve', digest: DIGEST }], DIGEST, now)).toBe(false);
        expect(hasCurrentVote([{ decision: 'approve', digest: DIGEST, ts: 'soon' }], DIGEST, now)).toBe(false);
        expect(hasCurrentVote([{ decision: 'approve', digest: 'f'.repeat(64), ts: now }, null, 'x'], DIGEST, now)).toBe(false);
        // the Flags tab's own digest differs from the index's: the vote's card_digest is the one compared
        expect(hasCurrentVote([{ decision: 'abstain', digest: 'e'.repeat(64), card_digest: DIGEST, ts: now }], DIGEST, now)).toBe(true);
        expect(hasCurrentVote([{ decision: 'abstain', digest: DIGEST, card_digest: 'e'.repeat(64), ts: now }], DIGEST, now)).toBe(false);
        expect(hasCurrentVote([{ decision: 'withdraw', digest: DIGEST, ts: now }], DIGEST, now)).toBe(false);
        expect(hasCurrentVote([{ decision: 'abstain', digest: DIGEST, ts: now - VOTE_STALE_MS }], DIGEST, now)).toBe(true);
        expect(hasCurrentVote([{ decision: 'abstain', digest: DIGEST, ts: new Date(now - VOTE_STALE_MS - 1).toISOString() }], DIGEST, now)).toBe(false);
    });
    test('a block stands until withdrawn or overridden, on any evidence and at any age (spec §3, owner 2026-12-05)', () => {
        const now = Date.UTC(2026, 11, 5);
        const old = { user: 'jack', decision: 'block', digest: 'e'.repeat(64), card_digest: 'e'.repeat(64), ts: new Date(now - 3 * VOTE_STALE_MS).toISOString(), id: 'b1' };
        expect(hasCurrentVote([old], DIGEST, now)).toBe(true);
        expect(hasCurrentVote([{ ...old, decision: 'withdraw' }], DIGEST, now)).toBe(false);
        // an override lifts the block it names: by id, or by time for a block cast before votes had ids
        expect(hasCurrentVote([old], DIGEST, now, [{ user: 'jack', block_id: 'b1', block_ts: old.ts }])).toBe(false);
        expect(hasCurrentVote([{ ...old, id: undefined }], DIGEST, now, [{ user: 'jack', block_ts: old.ts }])).toBe(false);
        // and never a newer block, nor someone else's
        expect(hasCurrentVote([{ ...old, id: 'b2' }], DIGEST, now, [{ user: 'jack', block_id: 'b1', block_ts: old.ts }])).toBe(true);
        expect(hasCurrentVote([old], DIGEST, now, [{ user: 'kim', block_id: 'b1' }, null, 'x'])).toBe(true);
        // an empty block_id falls back to block_ts, as tally's truthy check does
        expect(hasCurrentVote([old], DIGEST, now, [{ user: 'jack', block_id: '', block_ts: old.ts }])).toBe(false);
        // the owner's own block is never lifted by an override (tally's isOwnerVote): by account name, else by role
        expect(hasCurrentVote([{ ...old, user: 'saiem' }], DIGEST, now, [{ user: 'saiem', block_id: 'b1' }], 'saiem')).toBe(true);
        expect(hasCurrentVote([{ ...old, role: 'owner' }], DIGEST, now, [{ user: 'jack', block_id: 'b1' }])).toBe(true);
        expect(hasCurrentVote([{ ...old, role: 'owner' }], DIGEST, now, [{ user: 'jack', block_id: 'b1' }], 'saiem')).toBe(false);
    });
    test('the cron logs every run but the unset secret, and never an address', () => {
        expect(flagNotifyLog({ sent: 0, failed: 0, skipped: NO_REVIEWERS })).toBeNull();
        expect(flagNotifyLog({ sent: 0, failed: 0, skipped: NO_REVIEWERS, ignored: ['jak'] })).toContain('"ignored":["jak"]');
        expect(flagNotifyLog({ sent: 0, failed: 0, skipped: 'FLAG_REVIEW_EMAILS is not valid JSON' })).toContain('not valid JSON');
        expect(flagNotifyLog({ sent: 2, failed: 1, ready: 4 })).toBe('flag-ready emails: {"sent":2,"failed":1,"ready":4}');
    });
    test('the cron fires at :25 of the scheduled minute', () => {
        expect(flagNotifyDue(Date.UTC(2026, 11, 5, 3, 25))).toBe(true);
        expect(flagNotifyDue(Date.UTC(2026, 11, 5, 3, 25, 59))).toBe(true);
        expect(flagNotifyDue(Date.UTC(2026, 11, 5, 3, 24, 59))).toBe(false);
        expect(flagNotifyDue(Date.UTC(2026, 11, 5, 3, 26))).toBe(false);
    });
});

describe('what the email says', () => {
    const reviewers = () => parseReviewerEmails(EMAILS, ACCOUNTS).reviewers;
    const about = () => ({ ...SLATE, summary: flagSummary(FEATURES_SRC, 'slate-sorts'), routes: CARD.manifest.routes });

    test("the first paragraph of the flag's own comment in its owner file is the summary", () => {
        const s = flagSummary(FEATURES_SRC, 'slate-sorts')!;
        expect(s.startsWith('TFD-3: the CFB scoreboard gets a sort row')).toBe(true);
        expect(s).toContain('Off: `?sort=` is never read and the scoreboard is unchanged.');
        expect(s).not.toMatch(/\/\/|\n/);
        expect(flagSummary(FEATURES_SRC.replace(/\n/g, '\r\n'), 'slate-sorts')).toBe(s);
        // nba's comment has a promotion checklist after a bare `//`: that is a note for whoever flips it, not what it does
        const nba = flagSummary(FEATURES_SRC, 'nba')!;
        expect(nba.startsWith('The whole NBA surface')).toBe(true);
        expect(nba).not.toContain('Promotion checklist');
        expect(flagSummary(FEATURES_SRC, 'no-such-flag')).toBeNull();
    });
    test('the email quotes whole sentences of the summary up to 400 characters, and points at the rest', () => {
        const nba = flagSummary(FEATURES_SRC, 'nba')!;
        const b = briefSummary(nba);
        expect(b.cut).toBe(true);
        expect(b.text.length).toBeLessThanOrEqual(400);
        expect(b.text.endsWith('nba_stats tables.')).toBe(true);
        expect(b.text).not.toContain("Promote to 'on'");
        const [owner] = parseReviewerEmails(EMAILS, ACCOUNTS).reviewers;
        const m = composeReadyEmail({ flag: 'nba', entry: { ...INDEX.flags!.nba, summary: nba }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).toContain(`What it does:\n${b.text} (more in the comment above 'nba' in astro/src/features/flags/states/basketball.ts)\n`);
        expect(briefSummary('One. Two.')).toEqual({ text: 'One. Two.', cut: false });
        expect(briefSummary('x'.repeat(500))).toEqual({ text: `${'x'.repeat(399)}…`, cut: true });
        // a first sentence over the limit is cut too, though more sentences follow
        expect(briefSummary(`${'x'.repeat(401)}. Next.`)).toEqual({ text: `${'x'.repeat(399)}…`, cut: true });
        expect(briefSummary(`${'x'.repeat(399)}. Next.`)).toEqual({ text: `${'x'.repeat(399)}.`, cut: true });
        // never half of a surrogate pair at the cut
        expect(briefSummary(`${'x'.repeat(398)}😀${'y'.repeat(10)}`).text).toBe(`${'x'.repeat(398)}…`);
    });
    test('the preview pages, the phone and desktop shots, the card and the vote link', async () => {
        const [owner, , jack] = reviewers();
        expect(jack.user).toBe('jack');
        const shots = await previewShots(CARD);
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: about(), shots, reviewer: jack, owner, origin: ORIGIN });
        expect(m.to).toBe('jack@example.com');
        expect(m.subject).toBe('Ready to proof: slate-sorts');
        expect(m.text).toContain('Hi Jack,');
        expect(m.text).toContain('What it does:\nTFD-3: the CFB scoreboard');
        expect(m.text).toContain('Pages to check, on the preview surface (turn preview on from https://gameonpaper.com/admin first;');
        for (const u of ['https://gameonpaper.com/preview', 'https://gameonpaper.com/preview?sort=quality', 'https://gameonpaper.com/preview?sort=wp']) {
            expect(m.text).toContain(`- ${u}\n`);
        }
        // the preview surface's shots only, each a link that serves the image
        expect(shots.length).toBe(6);
        expect(shots.every((s) => s.surface === 'preview')).toBe(true);
        expect(m.text).toContain(`- /?sort=quality, phone: ${FLAG_EVIDENCE_BASE}shots/home_sort_quality/preview-mobile-local.jpg`);
        expect(m.text).toContain(`- /, desktop: ${FLAG_EVIDENCE_BASE}shots/home/preview-desktop-local.jpg`);
        expect(m.text).not.toContain('public-');
        expect(m.text).toContain(`- the full card: ${FLAG_EVIDENCE_BASE}slate-sorts/evidence.json`);
        expect(m.text).toContain('Vote: https://gameonpaper.com/admin/flags/slate-sorts');
        // the Flags tab takes votes (VOTE_PAGE_LIVE): nobody is asked to reply, and nothing says it is not live
        expect(m.replyTo).toBeUndefined();
        expect(m.text).not.toMatch(/reply|not live/i);
        expect(m.text).toContain('or has a block that stands');
    });
    test('only paths on the site become links, on the uncached preview surface, query and fragment kept', () => {
        expect(previewUrl(ORIGIN, '/nba/game/401?season=2025#lineups')).toBe('https://gameonpaper.com/preview/nba/game/401?season=2025#lineups');
        expect(previewUrl(ORIGIN, '/')).toBe('https://gameonpaper.com/preview');
        for (const bad of ['//evil.example/x', 'https://evil.example/x', 'http://', '/\\evil.example', 'nba', 42, null]) {
            expect(previewUrl(ORIGIN, bad)).toBeNull();
        }
        const [owner] = reviewers();
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: { ...SLATE, routes: ['//evil.example/x', '/?sort=wp'] }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).not.toContain('evil');
        expect(m.text).toContain('- https://gameonpaper.com/preview?sort=wp\n');
        // routes that are not a list at all: no pages section, still an email
        expect(composeReadyEmail({ flag: 'slate-sorts', entry: { ...SLATE, routes: '/' }, shots: [], reviewer: owner, owner, origin: ORIGIN }).text).not.toContain('Pages to check');
    });
    test("a route that uses ?view= for its own content keeps it (bball-nba-cup's manifest)", () => {
        const [owner] = reviewers();
        const cup = { routes: ['/nba/cup', '/nba/cup?view=odds', '/nba/standings'], requires: ['nba'] };
        const m = composeReadyEmail({ flag: 'bball-nba-cup', entry: { ...SLATE, routes: cup.routes, requires: cup.requires }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text.split('\n').filter((l) => l.startsWith('- https://gameonpaper.com/preview/nba/'))).toEqual([
            '- https://gameonpaper.com/preview/nba/cup',
            '- https://gameonpaper.com/preview/nba/cup?view=odds',
            '- https://gameonpaper.com/preview/nba/standings',
        ]);
        expect(m.text).not.toContain('Pro pages');
    });
    test("a Pro page says it needs an entitlement too (pro-odds's manifest)", () => {
        const [owner] = reviewers();
        const pro = FLAG_EVIDENCE['pro-odds'];
        const m = composeReadyEmail({ flag: 'pro-odds', entry: { ...SLATE, routes: pro.routes, requires: pro.requires }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).toContain('- https://gameonpaper.com/preview/pro/odds\nThese are Pro pages: they also need a Pro entitlement');
    });
    test('with no owner address listed, nobody is asked to reply either', () => {
        const [jack] = parseReviewerEmails(JSON.stringify({ jack: 'jack@example.com' }), ACCOUNTS).reviewers;
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: about(), shots: [], reviewer: jack, owner: undefined, origin: ORIGIN });
        expect(m.replyTo).toBeUndefined();
        expect(m.text).not.toMatch(/reply|not live/i);
    });
    test('review screenshots belong to a listed page and agree with the captured device', async () => {
        const [phone] = (await previewShots(CARD)).filter(s => s.device === 'mobile');
        const card = { ...CARD, checks: { E5: { shots: [
            { ...phone, route: '/nfl' },
            { ...phone, route: '/?sort=quality' },
            { ...phone, device: 'desktop' },
            { ...phone, device: 'other' },
            { ...phone, path: phone.path.replace('preview-', 'public-') },
            phone,
        ] } } };
        expect(await previewShots(card, 1)).toEqual([phone]);
    });
    test('a shuffled review keeps both devices for the first four listed pages', async () => {
        const routes = [...CARD.manifest.routes, ...NBA_CARD.manifest.routes];
        const images = [...CARD.checks.E5.shots, ...NBA_CARD.checks.E5.shots];
        const card = { method: CARD.method, manifest: { routes }, checks: { E5: { complete: true, shots: images.toReversed() } } };
        const expected = [...await previewShots(CARD), ...await previewShots(NBA_CARD)];
        expect(routes).toHaveLength(5);
        expect(await reviewShots(card)).toEqual(expected.slice(0, 8));
        // The fifth pair still has to pass before the first four can be sent.
        card.checks.E5.shots = images.filter(s => s.path !== expected[9].path);
        expect(await reviewShots(card)).toBeNull();
    });
    test('a collision suffix must match the actual route', async () => {
        const phone = { route: '/a/b', surface: 'preview', device: 'mobile', path: 'shots/a-b_a51458f8/preview-mobile.jpg' };
        const shots = [{ ...phone, route: '/a-b' }, phone];
        expect(await previewShots({ checks: { E5: { shots } } })).toEqual([phone]);
    });
    test('two routes cannot share one pair of filenames', async () => {
        const routes = ['/a/b', '/a-b'];
        const shots = routes.flatMap(route => ['mobile', 'desktop'].map(device =>
            ({ route, surface: 'preview', device, path: 'shots/a-b/preview-' + device + '.jpg' })));
        const card = { method: 'production-preview', manifest: { routes }, checks: { E5: { complete: true, shots } } };
        expect(await reviewShots(card)).toBeNull();
        for (const shot of shots) {
            const suffix = shot.route === routes[0] ? '_a51458f8' : '_71b7c48b';
            shot.path = shot.path.replace('a-b/', 'a-b' + suffix + '/');
        }
        expect(await reviewShots(card)).toEqual(shots);
    });
    test('a shot path that leaves shots/ is dropped', async () => {
        const card = { checks: { E5: { shots: [
            { route: '/', surface: 'preview', device: 'mobile', path: 'shots/../../main/x.jpg' },
            { route: '/', surface: 'preview', device: 'mobile', path: 'https://evil.example/x.jpg' },
            { route: '/', surface: 'preview', device: 'desktop', path: 'shots/home/preview-desktop-local.jpg' },
        ] } } };
        expect((await previewShots(card)).map((s) => s.path)).toEqual(['shots/home/preview-desktop-local.jpg']);
        expect(await previewShots(null)).toEqual([]);
    });
    test('no description and no card: the email still names the flag, its card and the vote link', () => {
        const [owner] = reviewers();
        const m = composeReadyEmail({ flag: 'nba', entry: INDEX.flags!.nba, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).toContain("(no description yet: see the comment above 'nba' in astro/src/features/flags/states/basketball.ts)");
        expect(m.text).not.toContain('Pages to check');
        expect(m.text).toContain(`- the full card: ${FLAG_EVIDENCE_BASE}nba/evidence.json`);
    });
});

const mailedDigestsOf = (kv: ReturnType<typeof fakeKv>, user: string, flag = 'slate-sorts') =>
    JSON.parse(kv.m.get(notifyKey(flag, user)) ?? 'null') as string[] | null;

describe('the hourly run', () => {
    const ONLY = { 'slate-sorts': 'preview' } as Record<string, FeatureState>;
    // no pauses, and a cap above three reviewers; the cap tests set maxEmails back to the default
    const deps = (o: Partial<Parameters<typeof runFlagReadyNotify>[0]> = {}) => ({
        kv: fakeKv() as unknown as KVNamespace, accountsRaw: ACCOUNTS_RAW, emailsRaw: EMAILS, flags: ONLY,
        send: mailbox().send, fetchFn: fakeFetch(), pauseMs: 0, maxEmails: 10, ...o,
    });
    const asKv = (kv: ReturnType<typeof fakeKv>) => kv as unknown as KVNamespace;

    test('one email per reviewer per verdict digest: a second run sends nothing, a new digest sends again', async () => {
        const kv = fakeKv(); const box = mailbox();
        const d = deps({ kv: asKv(kv), send: box.send });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
        // the 12-04 index and card predate carrying routes and a summary: the routes come from the card's manifest
        expect(box.sent[0].text).toContain('- https://gameonpaper.com/preview?sort=wp\n');
        expect(box.sent[0].text).toContain('(no description yet');
        // one key per reviewer, each written once: KV takes one write a second to a key
        for (const u of ['saiem', 'akshay', 'jack']) expect(mailedDigestsOf(kv, u)).toEqual([DIGEST]);
        // Resend's idempotency key: per flag, reviewer, digest and email text, so a retried timeout is sent once
        expect(box.sent.map((m) => m.idempotencyKey?.replace(/[0-9a-f]{16}$/, 'H'))).toEqual(
            ['saiem', 'akshay', 'jack'].map((u) => `flag-ready/slate-sorts/${u}/${DIGEST}/H`));
        expect(new Set(box.sent.map((m) => m.idempotencyKey)).size).toBe(3);
        // each email is kept (pending) before it goes out, and recorded once it has
        expect(kv.writes.map((w) => w.k)).toEqual(['saiem', 'akshay', 'jack'].flatMap((u) => [pendingKey('slate-sorts', u, DIGEST), notifyKey('slate-sorts', u)]));

        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.sent.length).toBe(3);

        const B = 'f'.repeat(64);
        expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(indexOf({ 'slate-sorts': { verdict_digest: B } })) })).toMatchObject({ sent: 3 });
        expect(box.sent.length).toBe(6);
        expect(mailedDigestsOf(kv, 'jack')).toEqual([B, DIGEST]);
        // ...and back to A (a local-build card, then a production one, then local again): nobody is mailed a third time
        expect(await runFlagReadyNotify(d)).toMatchObject({ sent: 0 });
        expect(box.sent.length).toBe(6);
    });
    test(`the record keeps the last ${DIGESTS_KEPT} digests, and reads the one-string form`, async () => {
        const kv = fakeKv(); const box = mailbox();
        const old = Array.from({ length: DIGESTS_KEPT }, (_, i) => String(i).repeat(64));
        kv.m.set(notifyKey('slate-sorts', 'saiem'), JSON.stringify(old));
        kv.m.set(notifyKey('slate-sorts', 'akshay'), JSON.stringify(DIGEST));
        kv.m.set(notifyKey('slate-sorts', 'jack'), JSON.stringify([DIGEST]));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com']);
        expect(mailedDigestsOf(kv, 'saiem')).toEqual([DIGEST, ...old.slice(0, DIGESTS_KEPT - 1)]);
    });
    test('a vote on this evidence stops the emails; a stale vote, or a vote on another flag, does not', async () => {
        const voted = fakeKv(); const box = mailbox();
        voted.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: DIGEST, ts: Date.now() }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(voted), send: box.send }))).toMatchObject({ sent: 0 });
        expect(box.sent).toEqual([]);

        const stale = fakeKv();
        stale.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: 'f'.repeat(64), ts: Date.now() }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(stale), send: box.send }))).toMatchObject({ sent: 3 });

        // slate-sorts-2's vote is not slate-sorts's (the prefix ends at the colon)
        const other = fakeKv();
        other.m.set('flagvote:slate-sorts-2:jack', JSON.stringify({ decision: 'approve', digest: DIGEST, ts: Date.now() }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(other), send: mailbox().send }))).toMatchObject({ sent: 3 });

        // a vote over 14 days old on the run's clock is stale; the Flags tab's card_digest is what is compared
        const now = Date.UTC(2026, 11, 20);
        const old = fakeKv();
        old.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: DIGEST, ts: now - VOTE_STALE_MS - 1 }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(old), send: mailbox().send, now }))).toMatchObject({ sent: 3 });
        const tab = fakeKv();
        tab.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: 'e'.repeat(64), card_digest: DIGEST, ts: now }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(tab), send: mailbox().send, now }))).toMatchObject({ sent: 0 });
    });
    test('every page of votes is read: a current vote past the first page still stops the emails', async () => {
        const kv = fakeKv({ page: 10 });
        for (let i = 0; i < 10; i++) kv.m.set(`${voteKeyPrefix('slate-sorts')}u${i}`, JSON.stringify({ decision: 'approve', digest: 'f'.repeat(64), ts: Date.now() }));
        kv.m.set(`${voteKeyPrefix('slate-sorts')}zed`, JSON.stringify({ decision: 'approve', digest: DIGEST, ts: Date.now() }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: mailbox().send }))).toMatchObject({ sent: 0 });
        // both pages of votes, and no override list: there is no block to lift
        expect(kv.lists).toBe(2);
    });
    test('a block on older evidence still stops the emails, until the owner overrides it', async () => {
        const kv = fakeKv();
        const block = { user: 'jack', decision: 'block', reason: 'r', digest: 'f'.repeat(64), card_digest: 'f'.repeat(64), ts: new Date(Date.now() - 30 * 86_400_000).toISOString(), id: 'b1' };
        kv.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify(block));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: mailbox().send }))).toMatchObject({ sent: 0 });
        kv.m.set('flagoverride:slate-sorts:jack', JSON.stringify({ user: 'jack', block_id: 'b1', block_ts: block.ts, reason: 'fixed' }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: mailbox().send }))).toMatchObject({ sent: 3 });
    });
    test("the owner's own block stands even with an override record naming it (tally's rule)", async () => {
        const kv = fakeKv();
        const block = { user: 'saiem', role: 'reviewer', decision: 'block', reason: 'r', digest: 'f'.repeat(64), card_digest: 'f'.repeat(64), ts: new Date(Date.now() - 30 * 86_400_000).toISOString(), id: 's1' };
        kv.m.set(`${voteKeyPrefix('slate-sorts')}saiem`, JSON.stringify(block));
        kv.m.set('flagoverride:slate-sorts:saiem', JSON.stringify({ user: 'saiem', block_id: 's1', block_ts: block.ts }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: mailbox().send }))).toMatchObject({ sent: 0 });
    });
    test('an override past the first KV page still lifts its block', async () => {
        const kv = fakeKv({ page: 1 });
        const block = { user: 'jack', decision: 'block', reason: 'r', digest: 'f'.repeat(64), card_digest: 'f'.repeat(64), ts: new Date(Date.now() - 30 * 86_400_000).toISOString(), id: 'b1' };
        kv.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify(block));
        kv.m.set('flagoverride:slate-sorts:amy', JSON.stringify({ user: 'amy', block_id: 'a1', reason: 'other' }));
        kv.m.set('flagoverride:slate-sorts:jack', JSON.stringify({ user: 'jack', block_id: 'b1', block_ts: block.ts, reason: 'fixed' }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: mailbox().send }))).toMatchObject({ sent: 3 });
    });
    describe('the cutover baseline (owner, 2026-12-04: no backlog)', () => {
        const READY = readyFlags(INDEX, PINNED);
        const PREVIEW = previewFlags(INDEX, PINNED);
        const baselineOf = (kv: ReturnType<typeof fakeKv>) => JSON.parse(kv.m.get(BASELINE_KEY)!).flags;
        test('the first run records every ready flag at its evidence and mails nobody; later reviewers are not mailed them either', async () => {
            const kv = fakeKv({ baseline: false }); const box = mailbox(); const fetchFn = fakeFetch();
            const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: PINNED, now: Date.UTC(2026, 11, 5, 3, 25) });
            // every preview flag on the index, passing or not, goes in; 48 of them are passing
            expect(READY.length).toBe(48);
            expect(PREVIEW.length).toBeGreaterThan(READY.length);
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 48, baselined: PREVIEW.length });
            expect(baselineOf(kv)).toEqual(Object.fromEntries(PREVIEW.map((r) => [r.flag, r.digest])));
            expect(JSON.parse(kv.m.get(BASELINE_KEY)!).index_at).toBe(INDEX.generated_at);
            expect(JSON.parse(kv.m.get(BASELINE_KEY)!).at).toBe('2026-12-05T03:25:00.000Z');
            // no card is read and nothing is claimed
            expect(fetchFn.urls).toEqual([`${FLAG_EVIDENCE_BASE}index.json`]);
            expect(kv.writes.map((w) => w.k)).toEqual([BASELINE_KEY]);
            // the next run, with a fourth reviewer added, still sends nothing, and the baseline is never rewritten
            expect(await runFlagReadyNotify({ ...d, emailsRaw: FOUR })).toEqual({ sent: 0, failed: 0, ready: 48 });
            expect(box.tried).toEqual([]);
            expect(kv.writes.filter((w) => w.k === BASELINE_KEY).length).toBe(1);
        });
        test("new evidence for a baselined flag is mailed, and only that flag's", async () => {
            const kv = fakeKv({ baseline: false }); const box = mailbox();
            const d = deps({ kv: asKv(kv), send: box.send, flags: PINNED, fetchFn: fakeFetch() });
            await runFlagReadyNotify(d);
            const B = 'f'.repeat(64);
            const moved: EvidenceIndex = { ...INDEX, flags: { ...INDEX.flags, 'slate-sorts': { ...SLATE, verdict_digest: B } } };
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(moved) })).toEqual({ sent: 3, failed: 0, ready: 48 });
            expect(new Set(box.sent.map((m) => m.subject))).toEqual(new Set(['Ready to proof: slate-sorts']));
            expect(mailedDigestsOf(kv, 'jack')).toEqual([B]);
            // back to the baseline evidence: nobody is mailed for it
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 48 });
        });
        test('a flag that becomes ready after the baseline is mailed', async () => {
            const kv = fakeKv({ baseline: false }); const box = mailbox();
            const withoutNba: EvidenceIndex = { ...INDEX, flags: Object.fromEntries(Object.entries(INDEX.flags!).filter(([f]) => f !== 'nba')) };
            const d = deps({ kv: asKv(kv), send: box.send, flags: PINNED });
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(withoutNba) })).toMatchObject({ sent: 0, baselined: PREVIEW.length - 1 });
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch() })).toEqual({ sent: 3, failed: 0, ready: 48 });
            expect(new Set(box.sent.map((m) => m.subject))).toEqual(new Set(['Ready to proof: nba']));
        });
        test('a baseline that cannot be written sends nothing; the next run writes it', async () => {
            let down = true;
            const kv = fakeKv({ baseline: false, failWrite: (k) => down && k === BASELINE_KEY }); const box = mailbox();
            const d = deps({ kv: asKv(kv), send: box.send, flags: PINNED, fetchFn: fakeFetch() });
            await expect(runFlagReadyNotify(d)).rejects.toThrow('KV write failed');
            down = false;
            expect(await runFlagReadyNotify(d)).toMatchObject({ sent: 0, baselined: PREVIEW.length });
            expect(box.tried).toEqual([]);
        });
        test('a flag failing at the cutover that passes later on the same evidence is not mailed', async () => {
            const kv = fakeKv({ baseline: false }); const box = mailbox();
            const failing: EvidenceIndex = { ...INDEX, flags: { ...INDEX.flags, 'slate-sorts': { ...SLATE, automated_state: 'failing' } } };
            const d = deps({ kv: asKv(kv), send: box.send, flags: PINNED });
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(failing) })).toMatchObject({ sent: 0, ready: 47, baselined: PREVIEW.length });
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch() })).toEqual({ sent: 0, failed: 0, ready: 48 });
            expect(box.tried).toEqual([]);
        });
        test('an index with no preview flags records no baseline, so the backlog is not mailed later', async () => {
            const kv = fakeKv({ baseline: false }); const box = mailbox();
            const d = deps({ kv: asKv(kv), send: box.send, flags: PINNED });
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch({ generated_at: INDEX.generated_at }) }))
                .toEqual({ sent: 0, failed: 0, skipped: 'no preview flags on the evidence index: baseline not recorded' });
            expect(kv.m.has(BASELINE_KEY)).toBe(false);
            expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch() })).toMatchObject({ sent: 0, baselined: PREVIEW.length });
            expect(box.tried).toEqual([]);
        });
        test('an unreadable baseline is never overwritten: nobody is mailed, and the run says to delete it', async () => {
            const kv = fakeKv(); const box = mailbox();
            const bad = JSON.stringify({ flags: ['slate-sorts'] });
            kv.m.set(BASELINE_KEY, bad);
            expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toEqual({
                sent: 0, failed: 0, skipped: `${BASELINE_KEY} is unreadable: delete it to record a new baseline` });
            expect(kv.m.get(BASELINE_KEY)).toBe(bad);
            expect(box.tried).toEqual([]);
        });
        for (const bad of ['null', '{not json']) {
            test(`a stored baseline of ${bad} is there and unreadable, not missing: it is never written over`, async () => {
                const kv = fakeKv(); const box = mailbox();
                kv.m.set(BASELINE_KEY, bad);
                expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toEqual({
                    sent: 0, failed: 0, skipped: `${BASELINE_KEY} is unreadable: delete it to record a new baseline` });
                expect(kv.m.get(BASELINE_KEY)).toBe(bad);
                expect(box.tried).toEqual([]);
            });
        }
    });
    test('a flag turned on gets no email', async () => {
        const box = mailbox();
        expect(await runFlagReadyNotify(deps({ send: box.send, flags: { 'slate-sorts': 'on' } }))).toMatchObject({ sent: 0, ready: 0 });
        expect(box.sent).toEqual([]);
    });
    test(`at most ${MAX_EMAILS_PER_RUN} emails a run, so a backlog stays well inside Resend's daily quota`, async () => {
        // the published index's order (nba before slate-sorts), the two flags with a fixture card
        expect(MAX_EMAILS_PER_RUN).toBe(2);
        const kv = fakeKv(); const box = mailbox();
        const two = indexOf({ nba: {}, 'slate-sorts': {} });
        const fetchFn = fakeFetch(two);
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: { nba: 'preview', 'slate-sorts': 'preview' }, maxEmails: undefined });
        expect(readyFlags(INDEX, PINNED).map((r) => r.flag).filter((f) => f === 'nba' || f === 'slate-sorts')).toEqual(['nba', 'slate-sorts']);
        const runs: string[][] = [];
        for (let i = 0; i < 3; i++) {
            const before = box.sent.length;
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 0, ready: 2 });
            runs.push(box.sent.slice(before).map((m) => `${m.subject.replace('Ready to proof: ', '')} ${m.to.split('@')[0]}`));
        }
        expect(runs).toEqual([['nba owner', 'nba akshay'], ['nba jack', 'slate-sorts owner'], ['slate-sorts akshay', 'slate-sorts jack']]);
        // a flag everyone has been mailed about costs a KV read per reviewer: no vote list, no card fetch
        const lists = kv.lists; const urls = fetchFn.urls.length;
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 2 });
        expect(kv.lists).toBe(lists);
        expect(fetchFn.urls.slice(urls)).toEqual([`${FLAG_EVIDENCE_BASE}index.json`]);
    });
    test('the cap can stop a run part way through a flag; the next run mails only who is left', async () => {
        const kv = fakeKv(); const box = mailbox();
        const d = deps({ kv: asKv(kv), send: box.send, emailsRaw: FOUR, maxEmails: 3 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'dana@example.com', 'jack@example.com']);
    });
    test('reviewers whose sends keep failing do not take the cap from the one after them', async () => {
        const kv = fakeKv(); const box = mailbox((to) => to !== 'jack@example.com');
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        const d = deps({ kv: asKv(kv), send: box.send, maxEmails: 2, now: t0 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 2, ready: 1 });
        expect(box.tried).toEqual(['owner@example.com', 'akshay@example.com']);
        expect(kv.opts.get(downKey('saiem'))).toEqual({ expirationTtl: FAILED_KEPT_S });
        expect(await runFlagReadyNotify({ ...d, now: t0 + 3_600_000 })).toEqual({ sent: 1, failed: 0, ready: 1, backedOff: 2 });
        expect(box.tried.slice(2)).toEqual(['jack@example.com']);
        expect(mailedDigestsOf(kv, 'jack')).toEqual([DIGEST]);
    });
    test('a reviewer who failed long ago is tried after the others, and back in its place once a send works', async () => {
        const kv = fakeKv(); const box = mailbox();
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        kv.m.set(downKey('saiem'), String(t0 - FAILED_BACKOFF_MS));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, now: t0 }))).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(box.tried).toEqual(['akshay@example.com', 'jack@example.com', 'owner@example.com']);
        expect(kv.m.has(downKey('saiem'))).toBe(false);
    });
    test('reviewers with a failure on record share one attempt a run, so they cannot take the cap from a later flag', async () => {
        // owner and akshay failed hours ago (past the backoff) and still fail; jack has the first flag already and is due
        // on the second. Without the shared attempt, both failures spend the cap on nba and jack is never mailed.
        const kv = fakeKv(); const box = mailbox((to) => to !== 'jack@example.com');
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        kv.m.set(downKey('saiem'), String(t0 - 5 * 3_600_000));
        kv.m.set(downKey('akshay'), String(t0 - 4 * 3_600_000));
        kv.m.set(notifyKey('nba', 'jack'), JSON.stringify([INDEX.flags!.nba.verdict_digest]));
        const fetchFn = fakeFetch(indexOf({ nba: {}, 'slate-sorts': {} }));
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: { nba: 'preview', 'slate-sorts': 'preview' }, maxEmails: 3, now: t0 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 1, failed: 1, ready: 2 });
        expect(box.tried).toEqual(['jack@example.com', 'owner@example.com']);
        expect(mailedDigestsOf(kv, 'jack')).toEqual([DIGEST]);
    });
    test('a retry that throws ends the run for that reviewer: its later due flags wait for the next run', async () => {
        const kv = fakeKv(); const tried: string[] = [];
        const send = async (m: { to: string }) => { tried.push(m.to); if (m.to === 'owner@example.com') throw new Error('network'); return true; };
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        kv.m.set(downKey('saiem'), String(t0 - 4 * 3_600_000));
        const NBA = INDEX.flags!.nba.verdict_digest!;
        for (const u of ['akshay', 'jack']) for (const f of ['nba', 'slate-sorts']) kv.m.set(notifyKey(f, u), JSON.stringify([f === 'nba' ? NBA : DIGEST]));
        const fetchFn = fakeFetch(indexOf({ nba: {}, 'slate-sorts': {} }));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const d = deps({ kv: asKv(kv), send, fetchFn, flags: { nba: 'preview', 'slate-sorts': 'preview' }, maxEmails: 3, now: t0 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 2 });
        expect(tried).toEqual(['owner@example.com']);
    });
    test("a failing reviewer due on an earlier flag can't keep the retry from one due only on a later flag: they take turns", async () => {
        // the owner is due only on nba (the earlier flag), akshay only on slate-sorts; both still fail, akshay's record is
        // older. Each run's one retry goes to the longest-ago failure, and a failure moves that reviewer to the back.
        const kv = fakeKv(); const box = mailbox((to) => to !== 'jack@example.com');
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        const NBA = INDEX.flags!.nba.verdict_digest!;
        kv.m.set(downKey('saiem'), String(t0 - 4 * 3_600_000));
        kv.m.set(downKey('akshay'), String(t0 - 5 * 3_600_000));
        kv.m.set(notifyKey('slate-sorts', 'saiem'), JSON.stringify([DIGEST]));
        kv.m.set(notifyKey('nba', 'akshay'), JSON.stringify([NBA]));
        for (const f of ['nba', 'slate-sorts']) kv.m.set(notifyKey(f, 'jack'), JSON.stringify([f === 'nba' ? NBA : DIGEST]));
        const fetchFn = fakeFetch(indexOf({ nba: {}, 'slate-sorts': {} }));
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: { nba: 'preview', 'slate-sorts': 'preview' }, maxEmails: 2 });
        expect(await runFlagReadyNotify({ ...d, now: t0 })).toEqual({ sent: 0, failed: 1, ready: 2 });
        expect(await runFlagReadyNotify({ ...d, now: t0 + 3 * 3_600_000 })).toEqual({ sent: 0, failed: 1, ready: 2 });
        expect(await runFlagReadyNotify({ ...d, now: t0 + 6 * 3_600_000 })).toEqual({ sent: 0, failed: 1, ready: 2 });
        expect(box.tried).toEqual(['akshay@example.com', 'owner@example.com', 'akshay@example.com']);
    });
    test('a backoff record is a time inside FAILED_BACKOFF_MS; anything else is none', () => {
        const now = Date.UTC(2026, 11, 5);
        expect(backingOff(String(now - FAILED_BACKOFF_MS + 1), now)).toBe(true);
        expect(backingOff(String(now - FAILED_BACKOFF_MS), now)).toBe(false);
        for (const v of [null, '', 'x', '1e3', ' 5', now]) expect(backingOff(v, now)).toBe(false);
    });
    test('a failed send counts toward the cap, is not recorded, and that reviewer is not tried again that run', async () => {
        const kv = fakeKv(); let down = true; const box = mailbox((to) => down && to === 'akshay@example.com');
        const two = indexOf({ 'slate-sorts': {}, nba: {} });
        const fetchFn = fakeFetch(two);
        const t0 = Date.UTC(2026, 11, 5, 3, 25);
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: { 'slate-sorts': 'preview', nba: 'preview' }, maxEmails: 3, now: t0 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 1, ready: 2 });
        expect(box.tried).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
        // the cap was spent, so the run stopped before reading the next flag's card
        expect(fetchFn.urls).toEqual([`${FLAG_EVIDENCE_BASE}index.json`, `${FLAG_EVIDENCE_BASE}slate-sorts/evidence.json`]);
        // the next runs inside the backoff skip akshay: the others hear about nba, and akshay is not tried
        expect(await runFlagReadyNotify({ ...d, now: t0 + 3_600_000 })).toEqual({ sent: 2, failed: 0, ready: 2, backedOff: 1 });
        expect(box.tried.slice(3)).toEqual(['owner@example.com', 'jack@example.com']);
        expect(await runFlagReadyNotify({ ...d, now: t0 + FAILED_BACKOFF_MS - 1 })).toEqual({ sent: 0, failed: 0, ready: 2, backedOff: 1 });
        // once it ends, akshay is tried again on both flags
        down = false;
        expect(await runFlagReadyNotify({ ...d, now: t0 + FAILED_BACKOFF_MS })).toEqual({ sent: 2, failed: 0, ready: 2 });
        expect(box.tried.slice(5)).toEqual(['akshay@example.com', 'akshay@example.com']);
        expect(mailedDigestsOf(kv, 'akshay', 'nba')).toEqual([INDEX.flags!.nba.verdict_digest]);
        expect(kv.m.has(downKey('akshay'))).toBe(false);
    });
    test('the idempotency key: the same email the same key, another address another key, inside Resend\'s 256 characters', async () => {
        const m = { to: 'a@example.com', replyTo: 'o@example.com', subject: 's', text: 't' };
        const k = await readyIdempotencyKey('slate-sorts', 'jack', DIGEST, m);
        expect(k).toMatch(new RegExp(`^flag-ready/slate-sorts/jack/${DIGEST}/[0-9a-f]{16}$`));
        expect(await readyIdempotencyKey('slate-sorts', 'jack', DIGEST, { ...m })).toBe(k);
        for (const other of [{ to: 'b@example.com' }, { replyTo: undefined }, { subject: 's2' }, { text: 't2' }]) {
            expect(await readyIdempotencyKey('slate-sorts', 'jack', DIGEST, { ...m, ...other })).not.toBe(k);
        }
        const longest = Object.keys(FLAGS).reduce((a, b) => (b.length > a.length ? b : a));
        expect((await readyIdempotencyKey(longest, 'x'.repeat(24), DIGEST, m)).length).toBeLessThanOrEqual(256);
    });
    test('the same email retried keeps its idempotency key; a new night of the same evidence is a new key', async () => {
        const keyOf = async (index: EvidenceIndex) => {
            const box = mailbox();
            await runFlagReadyNotify(deps({ send: box.send, fetchFn: fakeFetch(index), emailsRaw: JSON.stringify({ saiem: 'owner@example.com' }) }));
            return box.sent[0].idempotencyKey;
        };
        const first = await keyOf(INDEX);
        expect(await keyOf(INDEX)).toBe(first);
        // a later run's card with the same verdict: the email names the new run, so Resend must not see the old key
        const later = await keyOf(indexOf({ 'slate-sorts': { generated_at: '2026-12-05T07:10:00Z' } }));
        expect(later).not.toBe(first);
        expect(later!.slice(0, -16)).toBe(first!.slice(0, -16));
    });
    describe('a send that may not have gone out', () => {
        const AK = 'akshay@example.com';
        const recorder = (ok: (m: { to: string }, n: number) => boolean | 'throw') => {
            const tried: { to: string; subject: string; text: string; idempotencyKey?: string }[] = [];
            let n = 0;
            const send = async (m: (typeof tried)[number]) => {
                tried.push(m); const v = ok(m, n++);
                if (v === 'throw') throw new Error('timeout');
                return v;
            };
            return { tried, send, of: (to: string) => tried.filter((m) => m.to === to) };
        };
        test('a failed send is kept, not recorded, and resent as it was, under the same key, after a new night of the same evidence', async () => {
            const kv = fakeKv(); let down = true;
            const box = recorder((m) => !(down && m.to === AK));
            const d = deps({ kv: asKv(kv), send: box.send, now: Date.UTC(2026, 11, 5, 3, 25) });
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 1, ready: 1 });
            expect(kv.m.has(notifyKey('slate-sorts', 'akshay'))).toBe(false);
            expect(kv.opts.get(pendingKey('slate-sorts', 'akshay', DIGEST))).toEqual({ expirationTtl: PENDING_TTL_S });
            down = false;
            const night = fakeFetch(indexOf({ 'slate-sorts': { generated_at: '2026-12-05T07:10:00Z' } }));
            expect(await runFlagReadyNotify({ ...d, fetchFn: night, now: Date.UTC(2026, 11, 5, 8, 25) })).toEqual({ sent: 1, failed: 0, ready: 1 });
            const [first, retry] = box.of(AK);
            expect(retry.idempotencyKey).toBe(first.idempotencyKey);
            expect(retry.text).toBe(first.text);
            expect(retry.subject).toBe(first.subject);
            // the evidence time in the resent text is the first attempt's, not the new night's
            expect(retry.text).not.toContain('2026-12-05 07:10');
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
        });
        test('a run cut short after a send went out (its record not written) resends under the same key, which Resend sends once', async () => {
            let kvDown = true;
            const kv = fakeKv({ failWrite: (k) => kvDown && k === notifyKey('slate-sorts', 'akshay') });
            const box = recorder(() => true);
            const d = deps({ kv: asKv(kv), send: box.send });
            // akshay's record fails, so the run stops on this flag before jack
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 0, ready: 1 });
            expect(box.tried.map((m) => m.to)).toEqual(['owner@example.com', AK]);
            kvDown = false;
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 0, ready: 1 });
            const [first, again] = box.of(AK);
            expect(again.idempotencyKey).toBe(first.idempotencyKey);
            expect(again.text).toBe(first.text);
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
            expect(mailedDigestsOf(kv, 'jack')).toEqual([DIGEST]);
        });
        test('a send that throws is resent next run under the same key', async () => {
            const kv = fakeKv();
            const box = recorder((_m, n) => (n === 0 ? 'throw' : true));
            const d = deps({ kv: asKv(kv), send: box.send });
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
            expect(kv.m.has(notifyKey('slate-sorts', 'saiem'))).toBe(false);
            expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
            const [first, again] = box.of('owner@example.com');
            expect(again.idempotencyKey).toBe(first.idempotencyKey);
        });
        /**
         * A stand-in for Resend's idempotency, as sendEmail sees it: a key that succeeded is kept 24 hours; the same key
         * and body replay (true, nothing delivered); the same key with another body is a 409, which sendEmail counts as
         * failed (false, nothing delivered); a failed request keeps nothing. `lost` delivers and then reports a failure,
         * as a timeout after Resend accepted the email does. `delivered` is what reached an inbox.
         */
        const resend = (down: (m: { to: string }) => boolean, lost: (m: { to: string }) => boolean = () => false) => {
            type M = { to: string; subject: string; text: string; replyTo?: string; idempotencyKey?: string };
            const keys = new Map<string, { body: string; at: number }>();
            const delivered: M[] = []; const tried: M[] = [];
            const clock = { now: 0 };
            const send = async (m: M) => {
                tried.push(m);
                if (down(m)) return false;
                const body = JSON.stringify([m.to, m.replyTo ?? null, m.subject, m.text]);
                const kept = m.idempotencyKey ? keys.get(m.idempotencyKey) : undefined;
                if (kept && clock.now - kept.at < 24 * 3_600_000) return kept.body === body;
                if (m.idempotencyKey) keys.set(m.idempotencyKey, { body, at: clock.now });
                delivered.push(m);
                // delivered, but the answer never came back (a timeout): sendEmail reports a failure
                return !lost(m);
            };
            return { send, tried, delivered, clock, to: (a: string) => delivered.filter((m) => m.to === a) };
        };
        const T0 = Date.UTC(2026, 11, 5, 3, 25);
        for (const hours of [23, 25]) {
            test(`a retry ${hours} hours later, after a new night of the same evidence, resends the first email under its key`, async () => {
                const kv = fakeKv(); let down = true;
                const rs = resend((m) => down && m.to === AK);
                const d = deps({ kv: asKv(kv), send: rs.send });
                rs.clock.now = T0;
                expect(await runFlagReadyNotify({ ...d, now: T0 })).toEqual({ sent: 2, failed: 1, ready: 1 });
                down = false;
                const later = T0 + hours * 3_600_000; rs.clock.now = later;
                const night = fakeFetch(indexOf({ 'slate-sorts': { generated_at: '2026-12-06T07:10:00Z' } }));
                expect(await runFlagReadyNotify({ ...d, fetchFn: night, now: later })).toEqual({ sent: 1, failed: 0, ready: 1 });
                const [first, retry] = rs.tried.filter((m) => m.to === AK);
                expect(retry.idempotencyKey).toBe(first.idempotencyKey);
                expect(retry.text).toBe(first.text);
                expect(retry.text).not.toContain('2026-12-06 07:10');
                expect(rs.to(AK)).toHaveLength(1);
                expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
            });
        }
        test('an address changed between attempts gets its own key: the email reaches the new address, with no 409', async () => {
            let kvDown = true;
            const kv = fakeKv({ failWrite: (k) => kvDown && k === notifyKey('slate-sorts', 'akshay') });
            const rs = resend(() => false);
            const d = deps({ kv: asKv(kv), send: rs.send });
            rs.clock.now = T0;
            await runFlagReadyNotify({ ...d, now: T0 });
            expect(rs.to(AK)).toHaveLength(1);
            kvDown = false;
            const moved = JSON.stringify({ ...JSON.parse(EMAILS), akshay: 'akshay@new.example.com' });
            rs.clock.now = T0 + 3_600_000;
            await runFlagReadyNotify({ ...d, emailsRaw: moved, now: T0 + 3_600_000 });
            const [old, moved2] = rs.tried.filter((m) => m.to.startsWith('akshay'));
            expect(moved2.idempotencyKey).not.toBe(old.idempotencyKey);
            expect(moved2.text).toBe(old.text);
            expect(rs.to('akshay@new.example.com')).toHaveLength(1);
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
        });
        test('the owner\'s address is not in the email any more, so a retry after it changed keeps its key: one delivery', async () => {
            const kv = fakeKv();
            const rs = resend(() => false, (m) => rs.delivered.filter((x) => x.to === m.to).length === 1 && m.to === AK);
            const d = deps({ kv: asKv(kv), send: rs.send });
            rs.clock.now = T0;
            expect(await runFlagReadyNotify({ ...d, now: T0 })).toEqual({ sent: 2, failed: 1, ready: 1 });
            const later = T0 + 3 * 3_600_000; rs.clock.now = later;
            const moved = JSON.stringify({ ...JSON.parse(EMAILS), saiem: 'owner@new.example.com' });
            expect(await runFlagReadyNotify({ ...d, emailsRaw: moved, now: later })).toEqual({ sent: 1, failed: 0, ready: 1 });
            const [first, retry] = rs.tried.filter((m) => m.to === AK);
            expect(retry.idempotencyKey).toBe(first.idempotencyKey);
            expect(rs.to(AK)).toHaveLength(1);
        });
        test('a send delivered but reported failed (a timeout) is retried after the backoff under its key: one delivery', async () => {
            let lose = true;
            const kv = fakeKv();
            const rs = resend(() => false, (m) => lose && m.to === AK);
            const d = deps({ kv: asKv(kv), send: rs.send });
            rs.clock.now = T0;
            expect(await runFlagReadyNotify({ ...d, now: T0 })).toEqual({ sent: 2, failed: 1, ready: 1 });
            lose = false;
            rs.clock.now = T0 + 3 * 3_600_000;
            expect(await runFlagReadyNotify({ ...d, now: rs.clock.now })).toEqual({ sent: 1, failed: 0, ready: 1 });
            const [a, b] = rs.tried.filter((m) => m.to === AK);
            expect(b.idempotencyKey).toBe(a.idempotencyKey);
            expect(rs.to(AK)).toHaveLength(1);
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
        });
        test('an older digest back after a newer one was mailed resends its own kept email: each digest delivered once', async () => {
            const B = 'b'.repeat(64);
            let lose = true;
            const kv = fakeKv();
            const rs = resend(() => false, (m) => lose && m.to === AK);
            const d = deps({ kv: asKv(kv), send: rs.send });
            rs.clock.now = T0;
            await runFlagReadyNotify({ ...d, now: T0 });
            lose = false;
            // the next night is digest B, mailed; then A comes back
            rs.clock.now = T0 + 4 * 3_600_000;
            await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(indexOf({ 'slate-sorts': { verdict_digest: B, generated_at: '2026-12-06T07:10:00Z' } })), now: rs.clock.now });
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([B]);
            rs.clock.now = T0 + 8 * 3_600_000;
            expect(await runFlagReadyNotify({ ...d, now: rs.clock.now })).toEqual({ sent: 1, failed: 0, ready: 1 });
            const tries = rs.tried.filter((m) => m.to === AK && m.idempotencyKey!.includes(DIGEST));
            expect(tries).toHaveLength(2);
            expect(tries[1].idempotencyKey).toBe(tries[0].idempotencyKey);
            expect(rs.to(AK).map((m) => m.idempotencyKey!.split('/')[3])).toEqual([DIGEST, B]);
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST, B]);
        });
        test('the bound: past Resend\'s 24 hours, a send whose outcome was unknown can go out a second time', async () => {
            let kvDown = true;
            const kv = fakeKv({ failWrite: (k) => kvDown && k === notifyKey('slate-sorts', 'akshay') });
            const rs = resend(() => false);
            const d = deps({ kv: asKv(kv), send: rs.send });
            rs.clock.now = T0;
            await runFlagReadyNotify({ ...d, now: T0 });
            // inside Resend's 24 hours the retry is a replay
            rs.clock.now = T0 + 23 * 3_600_000;
            await runFlagReadyNotify({ ...d, now: rs.clock.now });
            expect(rs.to(AK)).toHaveLength(1);
            kvDown = false;
            rs.clock.now = T0 + 25 * 3_600_000;
            await runFlagReadyNotify({ ...d, now: rs.clock.now });
            const [a, b] = rs.to(AK);
            expect(rs.to(AK)).toHaveLength(2);
            expect(b.idempotencyKey).toBe(a.idempotencyKey);
            expect(b.text).toBe(a.text);
            expect(mailedDigestsOf(kv, 'akshay')).toEqual([DIGEST]);
            // a timeout after delivery, then a day before the next attempt (the flag left the due list), is the same
            const kv2 = fakeKv(); let lose = true;
            const rs2 = resend(() => false, (m) => lose && m.to === AK);
            const d2 = deps({ kv: asKv(kv2), send: rs2.send });
            rs2.clock.now = T0;
            await runFlagReadyNotify({ ...d2, now: T0 });
            lose = false;
            rs2.clock.now = T0 + 25 * 3_600_000;
            await runFlagReadyNotify({ ...d2, now: rs2.clock.now });
            expect(rs2.to(AK)).toHaveLength(2);
        });
        test('a kept email for other evidence, or an unreadable one, is not reused', async () => {
            const kv = fakeKv(); const box = mailbox();
            kv.m.set(pendingKey('slate-sorts', 'saiem', DIGEST), JSON.stringify({ digest: 'f'.repeat(64), at: Date.now(), key: 'old', subject: 'old', text: 'old' }));
            kv.m.set(pendingKey('slate-sorts', 'akshay', DIGEST), JSON.stringify({ digest: DIGEST, at: Date.now(), key: 'old', subject: 'old' }));
            expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toEqual({ sent: 3, failed: 0, ready: 1 });
            expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill('Ready to proof: slate-sorts'));
            expect(box.sent.every((m) => m.idempotencyKey!.startsWith('flag-ready/'))).toBe(true);
            expect(JSON.parse(kv.m.get(pendingKey('slate-sorts', 'saiem', DIGEST))!).digest).toBe(DIGEST);
        });
        test('a kept email written before the Flags tab took votes is written again, without its "not live" line', async () => {
            const kv = fakeKv(); const box = mailbox();
            const NOT_LIVE = 'The Flags tab that takes votes is not live yet.';
            kv.m.set(pendingKey('slate-sorts', 'akshay', DIGEST), JSON.stringify({ digest: DIGEST, at: Date.now(), key: 'old', reply: NOT_LIVE, subject: 'Ready to proof: slate-sorts', text: `old\n${NOT_LIVE}` }));
            expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toEqual({ sent: 3, failed: 0, ready: 1 });
            const ak = box.sent.find((m) => m.to === AK)!;
            expect(ak.text).not.toContain('not live');
            expect(JSON.parse(kv.m.get(pendingKey('slate-sorts', 'akshay', DIGEST))!).reply).toBe('');
        });
    });
    test('a KV failure on one flag is logged, sends nothing for it, and the next flag still goes out', async () => {
        const kv = fakeKv({ failWrite: (k) => k === pendingKey('slate-sorts', 'saiem', DIGEST) });
        const box = mailbox();
        const two = indexOf({ 'slate-sorts': {}, nba: {} });
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(two), flags: { 'slate-sorts': 'preview', nba: 'preview' }, maxEmails: 10 });
        // keeping the first slate-sorts email fails, so nothing is sent for it this run
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 2 });
        expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill('Ready to proof: nba'));
    });
    test('no card yet, or a card from another run than the index: no email, nothing recorded, tried again next run', async () => {
        const kv = fakeKv(); const box = mailbox();
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(INDEX, {}) }))).toEqual({ sent: 0, failed: 0, ready: 1 });
        const B = indexOf({ 'slate-sorts': { verdict_digest: 'f'.repeat(64) } });
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(B, { 'slate-sorts': CARD }) }))).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.sent).toEqual([]);
        expect([...kv.m.keys()].filter((k) => k.startsWith('flagnotify:'))).toEqual([]);
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 3 });
    });
    test('local mail requires a verified commit even if both publications omit it', async () => {
        const kv = fakeKv();
        const box = mailbox();
        for (const commit of [undefined, 'bad', CARD.commit.slice(0, 39)]) {
            const index = indexOf({ 'slate-sorts': { commit } });
            const fetchFn = fakeFetch(index, { 'slate-sorts': { ...CARD, commit } });
            expect((await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn }))).sent).toBe(0);
        }
        expect(box.sent).toEqual([]);
    });

    test('local review mail never substitutes a different set of pages for an indexed route list', async () => {
        const box = mailbox();
        const kv = fakeKv();
        const routes = CARD.manifest.routes;
        const run = (paths: string[]) => runFlagReadyNotify(deps({
            kv: asKv(kv), send: box.send, fetchFn: fakeFetch(indexOf({ 'slate-sorts': { routes: paths } })),
        }));
        expect((await run(routes.slice(1))).sent).toBe(0);
        expect((await run([...routes].reverse())).sent).toBe(0);
        expect(box.sent).toEqual([]);
        expect((await run(routes)).sent).toBe(3);
    });

    test('missing, repeated or wrong-build screenshots cannot claim or send a review', async () => {
        const kv = fakeKv();
        const box = mailbox();
        const { shots } = CARD.checks.E5;
        const run = (images: unknown[]) => runFlagReadyNotify(deps({
            kv: asKv(kv), send: box.send, fetchFn: fakeFetch(indexOf({ 'slate-sorts': {} }), {
                'slate-sorts': { ...CARD, checks: { ...CARD.checks, E5: { complete: true, shots: images } } },
            }),
        }));
        for (const images of [shots.slice(1), [shots[1], ...shots.slice(1)],
            [{ ...shots[0], path: shots[0].path.replace('-local.jpg', '.jpg') }, ...shots.slice(1)]]) {
            expect((await run(images)).sent).toBe(0);
        }
        expect(box.tried).toEqual([]);
        expect((await run(shots)).sent).toBe(3);
    });

    test('production mail requires observations for the same deployment on every route', async () => {
        const kv = fakeKv();
        const box = mailbox();
        const routes: string[] = CARD.manifest.routes;
        const build = CARD.commit + '-1';
        const servedVersions = Object.fromEntries(routes.map(path => [path, [build]]));
        const shared = { method: 'production-preview', commit: CARD.commit, servedVersions };
        const index = indexOf({ 'slate-sorts': { ...shared, routes } });
        const E5 = { ...CARD.checks.E5, shots: CARD.checks.E5.shots.map((s: { path: string }) =>
            ({ ...s, path: s.path.replace('-local.jpg', '.jpg') })) };
        const card = { ...CARD, ...shared, checks: { ...CARD.checks, E5 }, generated_at: SLATE.generated_at, verdict_digest: DIGEST };
        const run = (patch: object) => runFlagReadyNotify(deps({
            kv: asKv(kv), send: box.send, fetchFn: fakeFetch(index, { 'slate-sorts': { ...card, ...patch } }),
        }));
        for (const patch of [
            { checks: CARD.checks }, { method: 'local-build' }, { commit: undefined }, { servedVersions: undefined },
            { manifest: { ...card.manifest, routes: routes.slice(1) } },
            { servedVersions: { ...servedVersions, [routes[0]]: [CARD.commit + '-2'] } },
        ]) expect((await run(patch)).sent).toBe(0);
        expect(box.sent).toEqual([]);
        expect((await run({})).sent).toBe(3);
    });

    test('a matching digest cannot mix another flag or measurement into the mail', async () => {
        const kv = fakeKv();
        const box = mailbox();
        for (const patch of [{ flag: 'nba' }, { generated_at: '2026-12-05T07:10:00Z' }, { generated_at: undefined }]) {
            const fetchFn = fakeFetch(INDEX, { 'slate-sorts': { ...CARD, ...patch } });
            expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn }))).toMatchObject({ sent: 0 });
        }
        expect(box.sent).toEqual([]);
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 3 });
    });
    test('a card republished incomplete with the same digest (a screenshot missing) gets no email until it passes again', async () => {
        const kv = fakeKv(); const box = mailbox();
        const incomplete = fakeFetch(INDEX, { 'slate-sorts': { ...CARD, verdict_digest: DIGEST, automated_state: 'incomplete' } });
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn: incomplete }))).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.tried).toEqual([]);
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 3 });
    });
    test.each([undefined, Date.now() - 60_000])('a vote stops remaining emails even after scheduled time %s', async (now) => {
        const kv = fakeKv(); const box = mailbox();
        const send = async (m: any) => {
            await box.send(m);
            kv.m.set(`${voteKeyPrefix('slate-sorts')}saiem`, JSON.stringify({ decision: 'approve', digest: DIGEST, ts: new Date().toISOString() }));
            return true;
        };
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send, now }))).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com']);
    });
    test('nothing is read, sent or logged with no address set (FLAG_REVIEW_EMAILS or the Accounts tab), or without named accounts or the namespace', async () => {
        const fetchFn = fakeFetch();
        const quiet = await runFlagReadyNotify(deps({ emailsRaw: undefined, fetchFn, flags: { ...ONLY, 'admin-accounts': 'preview' } }));
        expect(quiet).toMatchObject({ sent: 0, skipped: NO_REVIEWERS });
        // the hourly log line stays quiet in that state
        expect(flagNotifyLog(quiet)).toBeNull();
        expect(await runFlagReadyNotify(deps({ accountsRaw: undefined, fetchFn }))).toMatchObject({ skipped: 'no named admin accounts (ADMIN_ACCOUNTS)' });
        expect(await runFlagReadyNotify(deps({ kv: undefined, fetchFn }))).toMatchObject({ skipped: 'the GOP_ADMIN KV namespace is not bound' });
        expect(fetchFn.urls).toEqual([]);
    });
    test('the staged first send: only the owner listed, only the owner mailed', async () => {
        const box = mailbox();
        expect(await runFlagReadyNotify(deps({ emailsRaw: JSON.stringify({ saiem: 'owner@example.com' }), send: box.send }))).toMatchObject({ sent: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com']);
    });
    test('an unreadable index fails the run loudly', async () => {
        const fetchFn = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
        await expect(runFlagReadyNotify(deps({ fetchFn }))).rejects.toThrow(/index\.json: HTTP 503/);
    });

    // M2 (ACC-2026-0141): the Accounts tab's reviewers at their own row's address, beside FLAG_REVIEW_EMAILS
    // an account row and, when `email` is given, its address key (utils/adminAccounts.ts emailKey)
    const putUi = async (kv: ReturnType<typeof fakeKv>, u: string, name: string, o: Record<string, unknown> = {}) => {
        const { email, ...row } = o;
        kv.m.set(`admin:account:${u}`, await uiRow(u, name, row));
        if (typeof email === 'string') kv.m.set(`admin:account-email:${u}`, email);
    };
    const uiRow = async (u: string, name: string, o: Record<string, unknown> = {}) => {
        const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
        return JSON.stringify({ u, name, role: 'reviewer', salt, hash: await pbkdf2('pw-' + u, salt, 100_000), iter: 100_000,
            mustChange: false, invited: '2026-12-01T00:00:00.000Z', created: '', createdBy: 'saiem', updated: '', updatedBy: 'saiem', ...o });
    };
    const WITH_TAB = { ...ONLY, 'admin-accounts': 'preview' } as Record<string, FeatureState>;
    test('a UI reviewer with an address is mailed beside the secret\'s; pending, shadowed and duplicate rows are not', async () => {
        const kv = fakeKv(); const box = mailbox();
        await putUi(kv, 'erin', 'Erin', { email: 'erin@example.com' });
        await putUi(kv, 'finn', 'Finn', { email: 'finn@example.com', mustChange: true });
        await putUi(kv, 'gus', 'Gus');  // no address: nothing to say
        await putUi(kv, 'jack', 'Jack shadow', { email: 'shadow@example.com' });  // the secret has jack
        await putUi(kv, 'hal', 'Hal', { email: 'akshay@example.com' });  // akshay's address already
        const r = await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, flags: WITH_TAB }));
        expect(r).toEqual({ sent: 4, failed: 0, ready: 1, ignored: ['finn (first sign-in pending)', 'hal (address already a recipient)'] });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'erin@example.com', 'jack@example.com']);
        expect(mailedDigestsOf(kv, 'erin')).toEqual([DIGEST]);
        expect(box.sent.map((m) => m.to)).not.toContain('shadow@example.com');
    });
    test('with the flag off no account row is read; with FLAG_REVIEW_EMAILS unset a UI reviewer alone is mailed', async () => {
        const kv = fakeKv(); const box = mailbox();
        await putUi(kv, 'erin', 'Erin', { email: 'erin@example.com' });
        const listed: string[] = [];
        const realList = kv.list.bind(kv);
        (kv as any).list = async (o: { prefix: string }) => { listed.push(o.prefix); return realList(o as any); };
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).not.toContain('erin@example.com');
        expect(listed.filter((p) => p.startsWith('admin:account'))).toEqual([]);
        const kv2 = fakeKv(); const box2 = mailbox();
        await putUi(kv2, 'erin', 'Erin', { email: 'erin@example.com' });
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv2), send: box2.send, flags: WITH_TAB, emailsRaw: undefined }))).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box2.sent.map((m) => m.to)).toEqual(['erin@example.com']);
    });
    test('moving a reviewer from the secret to the tab keeps their name, so nobody is mailed twice for one digest', async () => {
        const kv = fakeKv(); const box = mailbox();
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, flags: WITH_TAB }))).toMatchObject({ sent: 3 });
        // jack leaves the secret and FLAG_REVIEW_EMAILS, and comes back as a UI account at the same address
        const moved = JSON.stringify(ACCOUNTS.filter((a) => a.u !== 'jack'));
        await putUi(kv, 'jack', 'Jack', { email: 'jack@example.com' });
        const r = await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, flags: WITH_TAB, accountsRaw: moved,
            emailsRaw: JSON.stringify({ saiem: 'owner@example.com', akshay: 'akshay@example.com' }) }));
        expect(r).toEqual({ sent: 0, failed: 0, ready: 1 });
        // ...and a new digest reaches him at the row's address
        const B = 'e'.repeat(64);
        await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, flags: WITH_TAB, accountsRaw: moved,
            emailsRaw: JSON.stringify({ saiem: 'owner@example.com', akshay: 'akshay@example.com' }), fetchFn: fakeFetch(indexOf({ 'slate-sorts': { verdict_digest: B } })) }));
        expect(box.sent.slice(3).map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
    });
    test('an account list that fails leaves the secret\'s reviewers mailed', async () => {
        const kv = fakeKv(); const box = mailbox();
        const realList = kv.list.bind(kv);
        (kv as any).list = async (o: { prefix: string }) => { if (o.prefix === 'admin:account:') throw new Error('kv down'); return realList(o as any); };
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, flags: WITH_TAB }))).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(err.mock.calls.flat().join(' ')).toContain("Accounts tab's reviewers could not be read");
        err.mockRestore();
    });
    test('withUiReviewers: owner first, then by name; an invalid address is named, never shown', () => {
        const { reviewers: fromSecret } = parseReviewerEmails(EMAILS, ACCOUNTS);
        const out = withUiReviewers(fromSecret, ACCOUNTS, [
            { u: 'zed', name: 'Zed', email: 'zed@example.com', mustChange: false },
            { u: 'bob', name: 'Bob', email: 'not-an-address', mustChange: false },
        ]);
        expect(out.reviewers.map((r) => r.user)).toEqual(['saiem', 'akshay', 'jack', 'zed']);
        expect(out.ignored).toEqual(['bob']);
    });
    test('FLAG_REVIEW_EMAILS: two names with one address get one email (the owner, then by name, keeps it)', () => {
        const { reviewers, ignored } = parseReviewerEmails(JSON.stringify({ jack: 'shared@example.com', saiem: 'Shared@example.com', akshay: 'a@example.com' }), ACCOUNTS);
        expect(reviewers.map((r) => r.user)).toEqual(['saiem', 'akshay']);
        expect(ignored).toEqual(['jack (address already a recipient)']);
    });
});
