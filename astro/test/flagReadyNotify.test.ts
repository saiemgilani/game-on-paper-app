// "Ready to proof" emails (ACC-2026-0143): utils/flagReadyNotify.ts and resources/flagReadyNotify.ts, run against the
// evidence index and the slate-sorts and nba cards the nightly job published on 2026-12-04 (fixtures/flag-evidence/). The runs
// use the flag states of that day (PINNED: every flag on the index in preview, but season-target-tree, which #646
// turned on), so a later promotion never moves these tests; one test reads the FLAGS this tree deploys.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { flagSummary } from '../scripts/lib/flag-evidence-checks.mjs';
import { runFlagReadyNotify } from '../src/resources/flagReadyNotify';
import { pbkdf2, type AdminAccount } from '../src/utils/adminSession';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { FLAGS, type FeatureState } from '../src/utils/features';
import {
    composeReadyEmail, DIGESTS_KEPT, FLAG_EVIDENCE_BASE, flagNotifyDue, flagNotifyLog, flagsNeeded, hasCurrentVote, MAX_EMAILS_PER_RUN, notifyKey,
    parseReviewerEmails, previewShots, previewUrl, readyFlags, voteKeyPrefix, type EvidenceIndex,
} from '../src/utils/flagReadyNotify';

const INDEX: EvidenceIndex = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/flag-evidence/index-2026-12-04.json.gz', import.meta.url))).toString());
const CARD = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
const NBA_CARD = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/nba-2026-12-04.json', import.meta.url), 'utf8'));
const FEATURES_SRC = readFileSync(new URL('../src/utils/features.ts', import.meta.url), 'utf8');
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

function fakeKv(o: { failPut?: (k: string) => boolean } = {}) {
    const m = new Map<string, string>();
    const kv = {
        m,
        lists: 0,
        async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; },
        async put(k: string, v: string) { if (o.failPut?.(k)) throw new Error('KV put failed'); m.set(k, v); },
        async list({ prefix, limit }: { prefix: string; limit?: number }) {
            kv.lists++;
            return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit ?? 1000).map((name) => ({ name })) };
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
        : real[f] && { ...real[f], verdict_digest: index.flags?.[f]?.verdict_digest ?? real[f].verdict_digest };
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
    const sent: { to: string; subject: string; text: string; replyTo?: string }[] = [];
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
    test('a vote counts only on the evidence it was cast on', () => {
        expect(hasCurrentVote([{ decision: 'approve', digest: DIGEST }], DIGEST)).toBe(true);
        expect(hasCurrentVote([{ decision: 'approve', digest: 'f'.repeat(64) }, null, 'x'], DIGEST)).toBe(false);
    });
    test('the cron logs every run but the unset secret, and never an address', () => {
        expect(flagNotifyLog({ sent: 0, failed: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)' })).toBeNull();
        expect(flagNotifyLog({ sent: 0, failed: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)', ignored: ['jak'] })).toContain('"ignored":["jak"]');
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

    test("the first paragraph of the flag's own comment in features.ts is the summary", () => {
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
    test('the preview pages, the phone and desktop shots, the card and the vote link', () => {
        const [owner, , jack] = reviewers();
        expect(jack.user).toBe('jack');
        const shots = previewShots(CARD);
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: about(), shots, reviewer: jack, owner, origin: ORIGIN });
        expect(m.to).toBe('jack@example.com');
        expect(m.subject).toBe('Ready to proof: slate-sorts');
        expect(m.text).toContain('Hi Jack,');
        expect(m.text).toContain('What it does:\nTFD-3: the CFB scoreboard');
        for (const u of ['https://gameonpaper.com/?view=preview', 'https://gameonpaper.com/?sort=quality&view=preview', 'https://gameonpaper.com/?sort=wp&view=preview']) {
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
        // the Flags tab is not live, so the verdict comes back by reply, to the owner
        expect(m.text).toContain('the reply goes to Saiem');
        expect(m.replyTo).toBe('owner@example.com');
        const own = composeReadyEmail({ flag: 'slate-sorts', entry: about(), shots, reviewer: owner, owner, origin: ORIGIN });
        expect(own.replyTo).toBeUndefined();
        expect(own.text).not.toContain('the reply goes to');
    });
    test('only paths on the site become links; a fragment stays after the view parameter', () => {
        expect(previewUrl(ORIGIN, '/nba/game/401?season=2025#lineups')).toBe('https://gameonpaper.com/nba/game/401?season=2025&view=preview#lineups');
        for (const bad of ['//evil.example/x', 'https://evil.example/x', 'http://', '/\\evil.example', 'nba', 42, null]) {
            expect(previewUrl(ORIGIN, bad)).toBeNull();
        }
        const [owner] = reviewers();
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: { ...SLATE, routes: ['//evil.example/x', '/?sort=wp'] }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).not.toContain('evil');
        expect(m.text).toContain('- https://gameonpaper.com/?sort=wp&view=preview\n');
        // routes that are not a list at all: no pages section, still an email
        expect(composeReadyEmail({ flag: 'slate-sorts', entry: { ...SLATE, routes: '/' }, shots: [], reviewer: owner, owner, origin: ORIGIN }).text).not.toContain('Pages to check');
    });
    test("a route that uses ?view= for its own content keeps it and turns the flag on with ?flags= (bball-nba-cup's manifest)", () => {
        const [owner] = reviewers();
        const cup = FLAG_EVIDENCE['bball-nba-cup'];
        expect(flagsNeeded('bball-nba-cup', cup)).toEqual(['bball-nba-cup', 'nba']);
        const m = composeReadyEmail({ flag: 'bball-nba-cup', entry: { ...SLATE, routes: cup.routes, leagues: cup.leagues, requires: cup.requires }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        const links = m.text.split('\n').filter((l) => l.startsWith('- https://gameonpaper.com/nba/'));
        expect(links).toEqual([
            '- https://gameonpaper.com/nba/cup?view=preview',
            '- https://gameonpaper.com/nba/cup?view=odds&flags=bball-nba-cup%3Aon%2Cnba%3Aon',
            '- https://gameonpaper.com/nba/standings?view=preview',
        ]);
        expect(new URL(links[1].slice(2)).searchParams.get('flags')).toBe('bball-nba-cup:on,nba:on');
        expect(previewUrl(ORIGIN, '/nba/cup?view=odds')).toBeNull();
        expect(m.text).not.toContain('Pro pages');
    });
    test("a Pro page says it needs an entitlement too (pro-odds's manifest)", () => {
        const [owner] = reviewers();
        const pro = FLAG_EVIDENCE['pro-odds'];
        const m = composeReadyEmail({ flag: 'pro-odds', entry: { ...SLATE, routes: pro.routes, leagues: pro.leagues, requires: pro.requires }, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).toContain('- https://gameonpaper.com/pro/odds?view=preview\nThese are Pro pages: they also need a Pro entitlement');
    });
    test('with no owner address listed, nobody is asked to reply (the reply would reach the sender)', () => {
        const [jack] = parseReviewerEmails(JSON.stringify({ jack: 'jack@example.com' }), ACCOUNTS).reviewers;
        const m = composeReadyEmail({ flag: 'slate-sorts', entry: about(), shots: [], reviewer: jack, owner: undefined, origin: ORIGIN });
        expect(m.replyTo).toBeUndefined();
        expect(m.text).not.toMatch(/reply/i);
        expect(m.text).toContain('The Flags tab that takes votes is not live yet.\n');
    });
    test('a shot path that leaves shots/ is dropped', () => {
        const card = { checks: { E5: { shots: [
            { route: '/', surface: 'preview', device: 'mobile', path: 'shots/../../main/x.jpg' },
            { route: '/', surface: 'preview', device: 'mobile', path: 'https://evil.example/x.jpg' },
            { route: '/', surface: 'preview', device: 'desktop', path: 'shots/home/preview-desktop-local.jpg' },
        ] } } };
        expect(previewShots(card).map((s) => s.path)).toEqual(['shots/home/preview-desktop-local.jpg']);
        expect(previewShots(null)).toEqual([]);
    });
    test('no description and no card: the email still names the flag, its card and the vote link', () => {
        const [owner] = reviewers();
        const m = composeReadyEmail({ flag: 'nba', entry: INDEX.flags!.nba, shots: [], reviewer: owner, owner, origin: ORIGIN });
        expect(m.text).toContain("(no description yet: see the comment above 'nba' in astro/src/utils/features.ts)");
        expect(m.text).not.toContain('Pages to check');
        expect(m.text).toContain(`- the full card: ${FLAG_EVIDENCE_BASE}nba/evidence.json`);
    });
});

const mailedDigestsOf = (kv: ReturnType<typeof fakeKv>, user: string, flag = 'slate-sorts') =>
    (JSON.parse(kv.m.get(notifyKey(flag)) ?? '{}') as Record<string, string[]>)[user];

describe('the hourly run', () => {
    const ONLY = { 'slate-sorts': 'preview' } as Record<string, FeatureState>;
    const deps = (o: Partial<Parameters<typeof runFlagReadyNotify>[0]> = {}) => ({
        kv: fakeKv() as unknown as KVNamespace, accountsRaw: ACCOUNTS_RAW, emailsRaw: EMAILS, flags: ONLY,
        send: mailbox().send, fetchFn: fakeFetch(), pauseMs: 0, ...o,
    });
    const asKv = (kv: ReturnType<typeof fakeKv>) => kv as unknown as KVNamespace;

    test('one email per reviewer per verdict digest: a second run sends nothing, a new digest sends again', async () => {
        const kv = fakeKv(); const box = mailbox();
        const d = deps({ kv: asKv(kv), send: box.send });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
        // the 12-04 index and card predate carrying routes and a summary: the routes come from the card's manifest
        expect(box.sent[0].text).toContain('- https://gameonpaper.com/?sort=wp&view=preview\n');
        expect(box.sent[0].text).toContain('(no description yet');
        expect(JSON.parse(kv.m.get(notifyKey('slate-sorts'))!)).toEqual({ saiem: [DIGEST], akshay: [DIGEST], jack: [DIGEST] });

        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.sent.length).toBe(3);

        const B = 'f'.repeat(64);
        expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(indexOf({ 'slate-sorts': { verdict_digest: B } })) })).toMatchObject({ sent: 3 });
        expect(box.sent.length).toBe(6);
        expect(JSON.parse(kv.m.get(notifyKey('slate-sorts'))!).jack).toEqual([B, DIGEST]);
        // ...and back to A (a local-build card, then a production one, then local again): nobody is mailed a third time
        expect(await runFlagReadyNotify(d)).toMatchObject({ sent: 0 });
        expect(box.sent.length).toBe(6);
    });
    test(`the record keeps the last ${DIGESTS_KEPT} digests, and reads the one-string form`, async () => {
        const kv = fakeKv(); const box = mailbox();
        const old = Array.from({ length: DIGESTS_KEPT }, (_, i) => String(i).repeat(64));
        kv.m.set(notifyKey('slate-sorts'), JSON.stringify({ saiem: old, akshay: DIGEST, jack: DIGEST }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com']);
        expect(JSON.parse(kv.m.get(notifyKey('slate-sorts'))!).saiem).toEqual([DIGEST, ...old.slice(0, DIGESTS_KEPT - 1)]);
    });
    test('a vote on this evidence stops the emails; a stale vote, or a vote on another flag, does not', async () => {
        const voted = fakeKv(); const box = mailbox();
        voted.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: DIGEST }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(voted), send: box.send }))).toMatchObject({ sent: 0 });
        expect(box.sent).toEqual([]);

        const stale = fakeKv();
        stale.m.set(`${voteKeyPrefix('slate-sorts')}jack`, JSON.stringify({ decision: 'approve', digest: 'f'.repeat(64) }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(stale), send: box.send }))).toMatchObject({ sent: 3 });

        // slate-sorts-2's vote is not slate-sorts's (the prefix ends at the colon)
        const other = fakeKv();
        other.m.set('flagvote:slate-sorts-2:jack', JSON.stringify({ decision: 'approve', digest: DIGEST }));
        expect(await runFlagReadyNotify(deps({ kv: asKv(other), send: mailbox().send }))).toMatchObject({ sent: 3 });
    });
    test('a flag turned on gets no email', async () => {
        const box = mailbox();
        expect(await runFlagReadyNotify(deps({ send: box.send, flags: { 'slate-sorts': 'on' } }))).toMatchObject({ sent: 0, ready: 0 });
        expect(box.sent).toEqual([]);
    });
    test(`at most ${MAX_EMAILS_PER_RUN} emails a run, so a backlog drains a flag an hour`, async () => {
        // the published index's order (nba before slate-sorts), the two flags with a fixture card
        const kv = fakeKv(); const box = mailbox();
        const two = indexOf({ nba: {}, 'slate-sorts': {} });
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(two), flags: { nba: 'preview', 'slate-sorts': 'preview' } });
        expect(readyFlags(INDEX, PINNED).map((r) => r.flag).filter((f) => f === 'nba' || f === 'slate-sorts')).toEqual(['nba', 'slate-sorts']);
        expect(await runFlagReadyNotify(d)).toEqual({ sent: MAX_EMAILS_PER_RUN, failed: 0, ready: 2 });
        expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill('Ready to proof: nba'));
        await runFlagReadyNotify(d);
        expect(box.sent.slice(3).map((m) => m.subject)).toEqual(Array(3).fill('Ready to proof: slate-sorts'));
        // a flag already mailed costs one KV read, no vote list and no card fetch
        const lists = kv.lists;
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 2 });
        expect(kv.lists).toBe(lists);
    });
    test('the cap can stop a run part way through a flag; the next run mails only who is left', async () => {
        const kv = fakeKv(); const box = mailbox();
        const d = deps({ kv: asKv(kv), send: box.send, emailsRaw: FOUR });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'dana@example.com', 'jack@example.com']);
    });
    test('a failed send counts toward the cap, is released, and that reviewer is not tried again that run', async () => {
        const kv = fakeKv(); let down = true; const box = mailbox((to) => down && to === 'akshay@example.com');
        const two = indexOf({ 'slate-sorts': {}, nba: {} });
        const fetchFn = fakeFetch(two);
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn, flags: { 'slate-sorts': 'preview', nba: 'preview' } });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 1, ready: 2 });
        expect(box.tried).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
        // the cap was spent, so the run stopped before reading the next flag's card
        expect(fetchFn.urls).toEqual([`${FLAG_EVIDENCE_BASE}index.json`, `${FLAG_EVIDENCE_BASE}slate-sorts/evidence.json`]);
        // next run: akshay fails once on slate-sorts and is then skipped for nba, so the others still hear about nba
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 1, ready: 2 });
        expect(box.tried.slice(3)).toEqual(['akshay@example.com', 'owner@example.com', 'jack@example.com']);
        down = false;
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 0, ready: 2 });
        expect(box.tried.slice(6)).toEqual(['akshay@example.com', 'akshay@example.com']);
        expect(mailedDigestsOf(kv, 'akshay', 'nba')).toEqual([INDEX.flags!.nba.verdict_digest]);
    });
    test('a KV failure on one flag is logged, sends nothing for it, and the next flag still goes out', async () => {
        const kv = fakeKv({ failPut: (k) => k === notifyKey('slate-sorts') });
        const box = mailbox();
        const two = indexOf({ 'slate-sorts': {}, nba: {} });
        const d = deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(two), flags: { 'slate-sorts': 'preview', nba: 'preview' }, maxEmails: 10 });
        // the claim before the first slate-sorts send fails, so nobody is mailed for it (and so nobody twice)
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 2 });
        expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill('Ready to proof: nba'));
    });
    test('a send that throws stays claimed: at most one email per digest, even if it did go out', async () => {
        const kv = fakeKv(); let n = 0;
        const send = async () => { if (n++ === 0) throw new Error('timeout'); return true; };
        const d = deps({ kv: asKv(kv), send });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(mailedDigestsOf(kv, 'saiem')).toEqual([DIGEST]);
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 0, ready: 1 });
        expect(n).toBe(3);
    });
    test('no card yet, or a card from another run than the index: no email, nothing recorded, tried again next run', async () => {
        const kv = fakeKv(); const box = mailbox();
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(INDEX, {}) }))).toEqual({ sent: 0, failed: 0, ready: 1 });
        const B = indexOf({ 'slate-sorts': { verdict_digest: 'f'.repeat(64) } });
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send, fetchFn: fakeFetch(B, { 'slate-sorts': CARD }) }))).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.sent).toEqual([]);
        expect(kv.m.has(notifyKey('slate-sorts'))).toBe(false);
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send: box.send }))).toMatchObject({ sent: 3 });
    });
    test('a vote cast while a flag is being mailed stops the rest of its emails', async () => {
        const kv = fakeKv(); const box = mailbox();
        const send = async (m: any) => {
            await box.send(m);
            kv.m.set(`${voteKeyPrefix('slate-sorts')}saiem`, JSON.stringify({ decision: 'approve', digest: DIGEST }));
            return true;
        };
        expect(await runFlagReadyNotify(deps({ kv: asKv(kv), send }))).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com']);
    });
    test('nothing is read or sent until FLAG_REVIEW_EMAILS is set, or without named accounts or the namespace', async () => {
        const fetchFn = fakeFetch();
        expect(await runFlagReadyNotify(deps({ emailsRaw: undefined, fetchFn }))).toMatchObject({ sent: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)' });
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
});
