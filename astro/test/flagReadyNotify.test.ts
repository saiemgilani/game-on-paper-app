// "Ready to proof" emails (ACC-2026-0143): utils/flagReadyNotify.ts and resources/flagReadyNotify.ts, run against the
// evidence index and the slate-sorts card the nightly job published on 2026-12-04 (fixtures/flag-evidence/), with the
// FLAGS this tree deploys.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { flagSummary } from '../scripts/lib/flag-evidence-checks.mjs';
import { runFlagReadyNotify } from '../src/resources/flagReadyNotify';
import { pbkdf2, type AdminAccount } from '../src/utils/adminSession';
import { FLAGS, type FeatureState } from '../src/utils/features';
import {
    composeReadyEmail, FLAG_EVIDENCE_BASE, MAX_EMAILS_PER_RUN, notifyKey, parseReviewerEmails, previewShots, previewUrl,
    readyFlags, voteKeyPrefix, type EvidenceIndex,
} from '../src/utils/flagReadyNotify';

const INDEX: EvidenceIndex = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/flag-evidence/index-2026-12-04.json.gz', import.meta.url))).toString());
const CARD = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
const FEATURES_SRC = readFileSync(new URL('../src/utils/features.ts', import.meta.url), 'utf8');
const ORIGIN = 'https://gameonpaper.com';

let ACCOUNTS: AdminAccount[];
let ACCOUNTS_RAW: string;
beforeAll(async () => {
    const make = async (u: string, name: string, role: 'owner' | 'reviewer'): Promise<AdminAccount> => {
        const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
        return { u, name, role, salt, hash: await pbkdf2('pw-' + u, salt, 100_000), iter: 100_000 };
    };
    ACCOUNTS = [await make('jack', 'Jack', 'reviewer'), await make('saiem', 'Saiem', 'owner'), await make('akshay', 'Akshay', 'reviewer')];
    ACCOUNTS_RAW = JSON.stringify(ACCOUNTS);
});
const EMAILS = JSON.stringify({ saiem: 'owner@example.com', jack: 'Jack@Example.com ', akshay: 'akshay@example.com' });

function fakeKv() {
    const m = new Map<string, string>();
    const kv = {
        m,
        lists: 0,
        async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; },
        async put(k: string, v: string) { m.set(k, v); },
        async list({ prefix, limit }: { prefix: string; limit?: number }) {
            kv.lists++;
            return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit ?? 1000).map((name) => ({ name })) };
        },
    };
    return kv;
}

/** serves the published index and the slate-sorts card; every other card is a 404, as a pruned one would be */
function fakeFetch(index: EvidenceIndex = INDEX) {
    const urls: string[] = [];
    const fn = (async (url: string) => {
        urls.push(String(url));
        if (url === `${FLAG_EVIDENCE_BASE}index.json`) return new Response(JSON.stringify(index));
        if (url === `${FLAG_EVIDENCE_BASE}slate-sorts/evidence.json`) return new Response(JSON.stringify(CARD));
        return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    return Object.assign(fn, { urls });
}

function mailbox(fail: (to: string) => boolean = () => false) {
    const sent: { to: string; subject: string; text: string; replyTo?: string }[] = [];
    const send = async (m: (typeof sent)[number]) => { if (fail(m.to)) return false; sent.push(m); return true; };
    return { sent, send };
}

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
        const ready = readyFlags(INDEX, FLAGS);
        const passingInIndex = Object.entries(INDEX.flags!).filter(([, e]) => e.automated_state === 'passing').map(([f]) => f);
        expect(ready.length).toBeGreaterThan(0);
        expect(ready.map((r) => r.flag)).toEqual(passingInIndex.filter((f) => FLAGS[f] === 'preview'));
        expect(ready.map((r) => r.flag)).toContain('slate-sorts');
        for (const r of ready) expect(r.digest).toBe(INDEX.flags![r.flag].verdict_digest);
    });
    test('a flag turned on since its card was made is not ready (season-target-tree went on in #646)', () => {
        expect(INDEX.flags!['season-target-tree'].automated_state).toBe('passing');
        expect(FLAGS['season-target-tree']).toBe('on');
        expect(readyFlags(INDEX, FLAGS).map((r) => r.flag)).not.toContain('season-target-tree');
    });
    test('failing, incomplete and malformed cards are not ready', () => {
        const flags = Object.fromEntries(Object.keys(INDEX.flags!).map((f) => [f, 'preview'])) as Record<string, FeatureState>;
        const states = new Set(readyFlags(INDEX, flags).map((r) => INDEX.flags![r.flag].automated_state));
        expect([...states]).toEqual(['passing']);
        const bad = { flags: { 'slate-sorts': { ...INDEX.flags!['slate-sorts'], verdict_digest: 'abc' } } };
        expect(readyFlags(bad, FLAGS)).toEqual([]);
        expect(readyFlags(null, FLAGS)).toEqual([]);
    });
});

describe('what the email says', () => {
    const reviewers = () => parseReviewerEmails(EMAILS, ACCOUNTS).reviewers;
    const about = () => ({ ...INDEX.flags!['slate-sorts'], summary: flagSummary(FEATURES_SRC, 'slate-sorts'), routes: CARD.manifest.routes });

    test("the flag's own comment from features.ts is the summary", () => {
        const s = flagSummary(FEATURES_SRC, 'slate-sorts')!;
        expect(s.startsWith('TFD-3: the CFB scoreboard gets a sort row')).toBe(true);
        expect(s).toContain('Off: `?sort=` is never read and the scoreboard is unchanged.');
        expect(s).not.toMatch(/\/\/|\n/);
        expect(flagSummary(FEATURES_SRC, 'no-such-flag')).toBeNull();
        expect(flagSummary(FEATURES_SRC.replace(/\n/g, '\r\n'), 'slate-sorts')).toBe(s);
    });
    test('the preview pages, the phone and desktop shots, the card and the vote link', () => {
        const [owner, , jack] = [reviewers()[0], reviewers()[1], reviewers()[2]];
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
    test('a route with a fragment keeps it after the view parameter; a shot path that leaves shots/ is dropped', () => {
        expect(previewUrl(ORIGIN, '/nba/game/401?season=2025#lineups')).toBe('https://gameonpaper.com/nba/game/401?season=2025&view=preview#lineups');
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

describe('the hourly run', () => {
    const ONLY = { 'slate-sorts': 'preview' } as Record<string, FeatureState>;
    const deps = (o: Partial<Parameters<typeof runFlagReadyNotify>[0]> = {}) => ({
        kv: fakeKv() as unknown as KVNamespace, accountsRaw: ACCOUNTS_RAW, emailsRaw: EMAILS, flags: ONLY,
        send: mailbox().send, fetchFn: fakeFetch(), ...o,
    });

    test('one email per reviewer per verdict digest: a second run sends nothing, a new digest sends again', async () => {
        const kv = fakeKv(); const box = mailbox();
        const d = deps({ kv: kv as unknown as KVNamespace, send: box.send });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 3, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
        // the 12-04 index and card predate carrying routes and a summary: the routes come from the card's manifest
        expect(box.sent[0].text).toContain('- https://gameonpaper.com/?sort=wp&view=preview\n');
        expect(box.sent[0].text).toContain('(no description yet');
        const digest = INDEX.flags!['slate-sorts'].verdict_digest!;
        expect(JSON.parse(kv.m.get(notifyKey('slate-sorts'))!)).toEqual({ saiem: digest, akshay: digest, jack: digest });

        expect(await runFlagReadyNotify(d)).toEqual({ sent: 0, failed: 0, ready: 1 });
        expect(box.sent.length).toBe(3);

        const changed = { flags: { 'slate-sorts': { ...INDEX.flags!['slate-sorts'], verdict_digest: 'f'.repeat(64) } } };
        expect(await runFlagReadyNotify({ ...d, fetchFn: fakeFetch(changed) })).toMatchObject({ sent: 3 });
        expect(box.sent.length).toBe(6);
    });
    test('a flag with a vote, or turned on, gets no email', async () => {
        const kv = fakeKv(); const box = mailbox();
        kv.m.set(`${voteKeyPrefix('slate-sorts')}jack`, '{"decision":"approve"}');
        expect(await runFlagReadyNotify(deps({ kv: kv as unknown as KVNamespace, send: box.send }))).toMatchObject({ sent: 0 });
        expect(await runFlagReadyNotify(deps({ send: box.send, flags: { 'slate-sorts': 'on' } }))).toMatchObject({ sent: 0, ready: 0 });
        expect(box.sent).toEqual([]);
    });
    test(`at most ${MAX_EMAILS_PER_RUN} emails a run, so a backlog drains a flag an hour`, async () => {
        const kv = fakeKv(); const box = mailbox(); const fetchFn = fakeFetch();
        const d = deps({ kv: kv as unknown as KVNamespace, send: box.send, fetchFn, flags: FLAGS });
        const ready = readyFlags(INDEX, FLAGS).map((r) => r.flag);
        await runFlagReadyNotify(d);
        expect(box.sent.length).toBe(MAX_EMAILS_PER_RUN);
        expect(new Set(box.sent.map((m) => m.subject))).toEqual(new Set([`Ready to proof: ${ready[0]}`]));
        await runFlagReadyNotify(d);
        expect(box.sent.slice(3).every((m) => m.subject === `Ready to proof: ${ready[1]}`)).toBe(true);
        // a flag already mailed costs one KV read, no vote list
        const lists = kv.lists;
        await runFlagReadyNotify(d);
        expect(kv.lists).toBe(lists + 1);
    });
    test('a failed send is not recorded, so the next run retries only that reviewer', async () => {
        const kv = fakeKv(); let down = true; const box = mailbox((to) => down && to === 'jack@example.com');
        const d = deps({ kv: kv as unknown as KVNamespace, send: box.send });
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 2, failed: 1, ready: 1 });
        down = false;
        expect(await runFlagReadyNotify(d)).toEqual({ sent: 1, failed: 0, ready: 1 });
        expect(box.sent.map((m) => m.to)).toEqual(['owner@example.com', 'akshay@example.com', 'jack@example.com']);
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
