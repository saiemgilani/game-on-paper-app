import { beforeEach, describe, expect, test, vi } from 'vitest';

// The Flags tab's voting rules (utils/flagVotes.ts) and its write API (/admin/api/flag-vote): staleness when the
// evidence, a note or a gate changes, the 14-day limit, held votes on an incomplete card, what a block does and who
// can override it, one current vote per account, and the card_digest the ready-to-proof emails read.

const secrets: Record<string, string | undefined> = {};
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
const kv = new Map<string, string>();
const fakeKv = {
    get: async (k: string, t?: string | { type?: string }) => { const v = kv.get(k) ?? null; return v && (typeof t === 'string' ? t : t?.type) === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { kv.set(k, v); },
    delete: async (k: string) => { kv.delete(k); },
    // KV lists keys in lexicographic order, `limit` at a time
    list: async ({ prefix, limit = 1000 }: { prefix: string; limit?: number }) => {
        const all = [...kv.keys()].filter((k) => k.startsWith(prefix)).sort();
        return { keys: all.slice(0, limit).map((name) => ({ name })), list_complete: all.length <= limit };
    },
};
const bindings = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('cloudflare:workers', () => ({ env: bindings }));
const audit: { action: string; detail: string; ok: boolean }[] = [];
vi.mock('../src/utils/telemetry', () => ({
    auditAdmin: (_l: unknown, action: string, detail: string, ok: boolean) => { audit.push({ action, detail, ok }); },
}));

import { POST } from '../src/pages/admin/api/flag-vote';
import { hasCurrentVote } from '../src/utils/flagReadyNotify';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import {
    cardAge, checkBlockers, EVIDENCE_BASE, feedbackForFlag, gateKey, gateStamps, gateStates, gopPrNumbers, noteStamp, parseGate, parseNote, readFlag, tabDigest, tally, voteKey, voteStatus,
    whatChanged, WRITE_LIMIT,
    type Card, type Note, type Override, type Vote,
} from '../src/utils/flagVotes';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-05T12:00:00Z');
const CARD_DIGEST = 'a'.repeat(64);
const card = (over: Partial<Card> = {}): Card => ({
    flag: 'x', generated_at: new Date(NOW - 6 * 3_600_000).toISOString(), automated_state: 'passing', verdict_digest: CARD_DIGEST,
    checks: { E1: { status: 'pass' }, E2: { status: 'pass' }, E3: { status: 'pass' }, E4: { status: 'pass' }, E5: { status: 'n/a', shots: [] }, E6: { status: 'n/a', prs: [568] }, E10: { status: 'pass' } },
    ...over,
});
const vote = (over: Partial<Vote>): Vote => ({
    flag: 'x', user: 'saiem', name: 'Saiem', role: 'owner', decision: 'approve', reason: '', spotcheck: '3 teams vs ESPN',
    digest: 'd1', card_digest: CARD_DIGEST, ts: new Date(NOW - DAY).toISOString(),
    basis: { statuses: { E1: 'pass' }, prs: [568], noteRev: 0, gates: {} }, ...over,
});
const base = { card: card(), digest: 'd1', gates: {}, note: null, votes: [] as Vote[], overrides: [] as Override[], owner: 'saiem', now: NOW };

describe('the digest a vote is cast on', () => {
    test('stable for the same inputs, and moves with the card, the note revision or a gate', async () => {
        const d = await tabDigest(CARD_DIGEST, null, { [GATE]: false });
        expect(d).toMatch(/^[0-9a-f]{64}$/);
        expect(await tabDigest(CARD_DIGEST, null, { [GATE]: false })).toBe(d);
        expect(await tabDigest('b'.repeat(64), null, { [GATE]: false })).not.toBe(d);
        expect(await tabDigest(CARD_DIGEST, noteStamp({ text: 'x', lag: null, backfill: [] }), { [GATE]: false })).not.toBe(d);
        expect(await tabDigest(CARD_DIGEST, null, { [GATE]: true })).not.toBe(d);
        // key order never matters
        expect(await tabDigest(CARD_DIGEST, null, { a: true, b: false })).toBe(await tabDigest(CARD_DIGEST, null, { b: false, a: true }));
    });
});

describe('staleness', () => {
    test('a vote is current on its digest, stale on another, stale after 14 days, held while the card is incomplete', () => {
        expect(voteStatus(vote({}), 'd1', 'passing', NOW)).toBe('current');
        expect(voteStatus(vote({}), 'd2', 'passing', NOW)).toBe('stale');
        expect(voteStatus(vote({ ts: new Date(NOW - 14 * DAY + 60_000).toISOString() }), 'd1', 'passing', NOW)).toBe('current');
        expect(voteStatus(vote({ ts: new Date(NOW - 15 * DAY).toISOString() }), 'd1', 'passing', NOW)).toBe('stale');
        // a blocked night (incomplete card) never stales a vote: it waits for a complete card that matches it
        expect(voteStatus(vote({}), 'd2', 'incomplete', NOW)).toBe('held');
        expect(voteStatus(vote({ decision: 'withdraw' }), 'd1', 'passing', NOW)).toBe('stale');
    });
    test('the badge and promotion check use the same exact E10 boundary', () => {
        for (const generated_at of ['2026-12-05', new Date(NOW + 1).toISOString(), new Date(NOW - 2 * DAY - 1).toISOString()]) {
            const { blocker } = cardAge(generated_at, NOW);
            expect(blocker).toMatch(/^E10:/);
            expect(checkBlockers(card({ generated_at }), {}, null, NOW)).toEqual([blocker]);
        }
        expect(cardAge(new Date(NOW - 2 * DAY).toISOString(), NOW)).toEqual({ hours: 48, blocker: null });
    });
    test('future and malformed approvals cannot qualify, while blocks still stand', () => {
        const v = vote({ ts: new Date(NOW + 1).toISOString() });
        expect(voteStatus(v, 'd1', 'passing', NOW)).toBe('stale');
        expect(whatChanged(v, v.basis!, NOW)).toContain('vote timestamp in the future');
        expect(voteStatus(v, 'd1', 'passing', NOW + 1)).toBe('current');
        for (const ts of [v.ts, '2026-12-05', '2026-12-05T00:00:00']) {
            expect(tally({ ...base, votes: [vote({ ts })] }).state).toBe('ready for votes');
            const block = vote({ ts, user: 'jack', role: 'reviewer', decision: 'block', reason: 'review needed' });
            expect(tally({ ...base, votes: [vote({}), block] }).state).toBe('ready for votes');
        }
    });
    test('a held approve does not count; a held block still stands; both count as current on a matching complete card', () => {
        const inc = card({ automated_state: 'incomplete' });
        const block = vote({ user: 'jack', name: 'Jack', role: 'reviewer', decision: 'block', reason: 'r', spotcheck: '' });
        const t = tally({ ...base, card: inc, digest: 'd-other', votes: [vote({}), block] });
        expect(t.votes.map((v) => v.status)).toEqual(['held', 'held']);
        expect(t.ownerApproved).toBe(false);
        expect(t.state).toBe('incomplete');
        expect(t.openBlocks.map((v) => v.user)).toEqual(['jack']);
        expect(tally({ ...base, votes: [vote({})] }).state).toBe('approved');
    });
    test('a withdrawn vote counts for nothing', () => {
        expect(tally({ ...base, votes: [vote({ decision: 'withdraw', spotcheck: '' })] }).state).toBe('ready for votes');
    });
    test('a stale vote says what changed', () => {
        const v = vote({});
        expect(whatChanged(v, { statuses: { E1: 'warn' }, prs: [568, 640], noteRev: 2, gates: { g: true } }, NOW))
            .toEqual(['E1 pass -> warn', 'new PR #640', 'note rev 0 -> 2', 'gate g cleared']);
        expect(whatChanged(vote({ ts: new Date(NOW - 20 * DAY).toISOString() }), v.basis, NOW)).toEqual(['over 14 days old']);
    });
    test('the outcome follows: an owner approve on old evidence no longer approves', () => {
        expect(tally({ ...base, votes: [vote({})] }).state).toBe('approved');
        expect(tally({ ...base, digest: 'd2', votes: [vote({})] }).state).toBe('ready for votes');
    });
});

describe('the checks gate the approval', () => {
    test('E1 warn needs a known-lag caveat naming the producer and the date', () => {
        const c = card({ checks: { ...card().checks, E1: { status: 'warn' } } });
        expect(checkBlockers(c, {}, null, NOW)).toEqual(['E1 warn: a known-lag caveat naming the producer and the expected date is required']);
        const note: Note = { rev: 1, text: '', lag: { producer: 'cfb-data nightly', expected: '2026-12-08' }, backfill: [], by: 'Saiem', ts: '' };
        expect(checkBlockers(c, {}, note, NOW)).toEqual([]);
    });
    test('gates, before-promotion backfill, a failing check and a card over 48 h all block', () => {
        const note: Note = { rev: 1, text: '', lag: null, by: '', ts: '', backfill: [{ item: 'regen json', when: 'before', done: false }, { item: 'later', when: 'after', done: false }] };
        expect(checkBlockers(card(), { 'live-game-check': false }, note, NOW)).toEqual(['E8: gate live-game-check not cleared', 'E9: backfill before promotion: regen json']);
        expect(checkBlockers(card({ automated_state: 'failing', checks: { ...card().checks, E3: { status: 'fail', reason: 'CLS 0.2' } } }), {}, null, NOW))
            .toEqual(['E3 failing: CLS 0.2']);
        expect(checkBlockers(card({ generated_at: new Date(NOW - 49 * 3_600_000).toISOString() }), {}, null, NOW)).toEqual(['E10: the card is older than 48 h']);
        expect(checkBlockers(card({ automated_state: 'incomplete' }), {}, null, NOW)[0]).toMatch(/incomplete/);
        expect(checkBlockers(null, {}, null, NOW)).toEqual(['no evidence card yet']);
    });
    test('states: incomplete, failing (incl. a stale card), ready for votes, approved', () => {
        expect(tally({ ...base, card: null }).state).toBe('incomplete');
        expect(tally({ ...base, card: card({ automated_state: 'incomplete' }) }).state).toBe('incomplete');
        expect(tally({ ...base, card: card({ automated_state: 'failing', checks: { ...card().checks, E1: { status: 'fail' } } }) }).state).toBe('failing');
        expect(tally({ ...base, card: card({ generated_at: new Date(NOW - 3 * DAY).toISOString() }), votes: [vote({})] }).state).toBe('failing');
        expect(tally({ ...base, gates: { g: false }, votes: [vote({})] }).state).toBe('ready for votes');
    });
});

describe('who decides', () => {
    const reviewer = (over: Partial<Vote>) => vote({ user: 'jack', name: 'Jack', role: 'reviewer', ...over });
    test('only the owner approves; a reviewer approve is advisory', () => {
        const t = tally({ ...base, votes: [reviewer({})] });
        expect(t.state).toBe('ready for votes');
        expect(t.waiting).toEqual(['the owner has not approved this evidence']);
        // the owner is whoever holds the role now, not what a vote recorded
        expect(tally({ ...base, owner: 'jack', votes: [vote({})] }).ownerApproved).toBe(false);
    });
    test("a reviewer's block stops it until the owner overrides it in writing", () => {
        const block = reviewer({ decision: 'block', reason: 'red-zone row wrong', spotcheck: '' });
        const t = tally({ ...base, votes: [vote({}), block] });
        expect(t.state).toBe('ready for votes');
        expect(t.waiting).toEqual(['block by Jack: red-zone row wrong']);
        const ov: Override = { flag: 'x', user: 'jack', by: 'Saiem', reason: 'fixed in #660', block_ts: block.ts, ts: block.ts };
        expect(tally({ ...base, votes: [vote({}), block], overrides: [ov] }).state).toBe('approved');
        // a new block (a new ts) is not covered by the old override
        const again = { ...block, ts: new Date(NOW - 1000).toISOString() };
        expect(tally({ ...base, votes: [vote({}), again], overrides: [ov] }).state).toBe('ready for votes');
        // a block that went stale still stands: only its author or a written override lifts it (security review M1)
        const stale = tally({ ...base, votes: [vote({}), { ...block, digest: 'old' }] });
        expect(stale.state).toBe('ready for votes');
        expect(stale.waiting).toEqual(['block by Jack (cast on older evidence; it stands until withdrawn or overridden): red-zone row wrong']);
        expect(tally({ ...base, votes: [vote({}), { ...block, digest: 'old', ts: new Date(NOW - 20 * DAY).toISOString() }] }).state).toBe('ready for votes');
    });
    test("an owner block is a veto, and an override never lifts the owner's own vote", () => {
        const own = vote({ decision: 'block', reason: 'not yet', spotcheck: '' });
        const ov: Override = { flag: 'x', user: 'saiem', by: 'Saiem', reason: 'x', block_ts: own.ts, ts: own.ts };
        expect(tally({ ...base, votes: [own], overrides: [ov] }).state).toBe('ready for votes');
    });
});

describe('what counts as measured evidence (Sourcery review)', () => {
    test('an unknown state, a missing status or an E2 warn blocks; E3 and E4 warn do not', () => {
        expect(checkBlockers(card({ automated_state: 'green' }), {}, null, NOW)).toEqual(['evidence state not recognised: green']);
        const missing = card();
        delete missing.checks.E3;
        expect(checkBlockers(missing, {}, null, NOW)).toEqual(['E3 not measured']);
        const e2 = card();
        e2.checks.E2 = { status: 'warn' };
        expect(checkBlockers(e2, {}, null, NOW)).toEqual(['E2 warn: the live check must pass']);
        const soft = card();
        soft.checks.E3 = { status: 'warn' };
        soft.checks.E4 = { status: 'warn' };
        expect(checkBlockers(soft, {}, null, NOW)).toEqual([]);
    });
    test('a gate write needs a real boolean', () => {
        expect(parseGate({ gate: 'g', cleared: 'true', note: 'n' }, ['g'])).toMatch(/true or false/);
        expect(parseGate({ gate: 'g', cleared: false }, ['g'])).toMatchObject({ cleared: false });
    });
    test('a known-lag date is a real calendar day, checked before any truncation', () => {
        for (const expected of ['2026-02-31', '2026-12-081', '2026-13-01', '12/08/2026']) {
            expect(parseNote({ lag: { producer: 'p', expected } })).toMatch(/expected date/);
        }
        expect(parseNote({ lag: { producer: 'p', expected: '2028-02-29' } })).toMatchObject({ lag: { expected: '2028-02-29' } });
    });
    test('twenty backfill items save with the blank row the editor adds; twenty-one do not', () => {
        const items = (n: number) => Array.from({ length: n }, (_, i) => ({ item: `i${i}`, when: 'after' }));
        expect(parseNote({ backfill: [...items(20), { item: '', when: 'before' }] })).toMatchObject({ backfill: expect.any(Array) });
        expect(parseNote({ backfill: items(21) })).toMatch(/at most 20/);
    });
    test('an override lifts the block it names by id, not a new block cast in the same millisecond', () => {
        const block = vote({ user: 'jack', name: 'Jack', role: 'reviewer', decision: 'block', reason: 'r', spotcheck: '', id: 'b1' });
        const ov: Override = { flag: 'x', user: 'jack', by: 'Saiem', reason: 'ok', block_ts: block.ts, block_id: 'b1', ts: block.ts };
        expect(tally({ ...base, votes: [vote({}), block], overrides: [ov] }).state).toBe('approved');
        expect(tally({ ...base, votes: [vote({}), { ...block, id: 'b2' }], overrides: [ov] }).state).toBe('ready for votes');
    });
    test("a gate's note and link are in the digest, not only when it was cleared", async () => {
        const g = (note: string) => ({ g: { cleared: true, note, link: '', by: 'J', ts: '2026-12-05T00:00:00.000Z' } });
        expect(await tabDigest(CARD_DIGEST, null, gateStamps(['g'], g('a')))).not.toBe(await tabDigest(CARD_DIGEST, null, gateStamps(['g'], g('b'))));
    });
});

describe('round 2 review', () => {
    test("the digest hashes the note's content, so two saves that land as the same revision still differ", async () => {
        const at = (text: string) => noteStamp({ rev: 1, text, lag: null, backfill: [], by: 'J', ts: '' } as Note);
        expect(await tabDigest(CARD_DIGEST, at('A'), {})).not.toBe(await tabDigest(CARD_DIGEST, at('B'), {}));
        expect(await tabDigest(CARD_DIGEST, at('A'), {})).toBe(await tabDigest(CARD_DIGEST, noteStamp({ text: 'A', lag: null, backfill: [] }), {}));
    });
    test('n/a counts only for E1; on E2-E4 it is a check that was not measured', () => {
        const e1 = card();
        e1.checks.E1 = { status: 'n/a' };
        expect(checkBlockers(e1, {}, null, NOW)).toEqual([]);
        const e2 = card();
        e2.checks.E2 = { status: 'n/a' };
        expect(checkBlockers(e2, {}, null, NOW)).toEqual(['E2 not measured']);
    });
    test('a known lag whose expected date has passed no longer covers an E1 warn', () => {
        const c = card();
        c.checks.E1 = { status: 'warn' };
        const note = (expected: string): Note => ({ rev: 1, text: '', lag: { producer: 'p', expected }, backfill: [], by: '', ts: '' });
        expect(checkBlockers(c, {}, note('2026-12-05'), NOW)).toEqual([]);
        expect(checkBlockers(c, {}, note('2026-12-04'), NOW)).toEqual(['E1 warn: the known-lag date 2026-12-04 has passed; update the caveat']);
    });
    test('more than 200 backfill rows are refused, not cut', () => {
        expect(parseNote({ backfill: Array.from({ length: 201 }, () => ({ item: '', when: 'before' })) })).toMatch(/at most 20/);
    });
    test('a gate cleared again shows as cleared again, not as a changed card', () => {
        const v = vote({ basis: { statuses: { E1: 'pass' }, prs: [568], noteRev: 0, gates: { g: '["t1","a",""]' } } });
        expect(whatChanged(v, { statuses: { E1: 'pass' }, prs: [568], noteRev: 0, gates: { g: '["t2","b",""]' } }, NOW)).toEqual(['gate g cleared again']);
    });
});

describe('notes and feedback', () => {
    test('parseNote keeps the lag only whole and drops empty backfill rows', () => {
        expect(parseNote({ text: ' t ', lag: { producer: 'x', expected: '' } })).toMatch(/producer and the expected date/);
        expect(parseNote({ text: 't', lag: { producer: '', expected: '' }, backfill: [{ item: '', when: 'before' }, { item: 'a', when: 'after', done: true }] }))
            .toEqual({ text: 't', lag: null, backfill: [{ item: 'a', when: 'after', done: true }] });
        expect(parseNote({ backfill: [{ item: 'a', when: 'soon' }] })).toMatch(/before or after/);
    });
    test('E7 matches feedback by PR or by route, open items first', () => {
        expect(gopPrNumbers(['GOP#568', 'sdv-db#281', 'https://github.com/saiemgilani/game-on-paper-app/pull/601'])).toEqual([568, 601]);
        const e = (id: string, prs: string[], page: string, status: string) => ({ id, prs, page, status, created_at: `2026-12-0${id}T00:00:00Z` });
        const got = feedbackForFlag([e('1', ['GOP#568'], '', 'shipped'), e('2', [], 'https://gameonpaper.com/scoreboard?x=1', 'new'), e('3', [], 'https://gameonpaper.com/other', 'new')],
            [568], ['/scoreboard'], ['new', 'triaged', 'in-progress']);
        expect(got.map((x) => x.id)).toEqual(['2', '1']);
    });
});

// ---------------------------------------------------------------- the API

const GATED = Object.keys(FLAG_EVIDENCE).find((f) => FLAGS[f] === 'preview' && (FLAG_EVIDENCE[f].gates ?? []).length === 1)!;
const GATE = FLAG_EVIDENCE[GATED].gates![0];
const PLAIN = Object.keys(FLAG_EVIDENCE).find((f) => FLAGS[f] === 'preview' && !(FLAG_EVIDENCE[f].gates ?? []).length)!;
const OWNER = { adminAuthed: true, adminActor: 'saiem', adminUser: { user: 'saiem', name: 'Saiem', role: 'owner' } };
const JACK = { adminAuthed: true, adminActor: 'jack', adminUser: { user: 'jack', name: 'Jack', role: 'reviewer' } };
const SERVICE = { adminAuthed: true, adminActor: 'svc:ops', adminUser: { user: 'svc:ops', name: 'Service account', role: 'service' } };
let cards: Record<string, Card>;

async function call(locals: Record<string, unknown>, body: unknown, headers: Record<string, string> = {}) {
    const url = 'https://gameonpaper.com/admin/api/flag-vote';
    const request = new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
    const res = await (POST as any)({ locals, request, url: new URL(url) });
    return { res, json: await res.json() };
}
/** the digest the page would show now: the card's, the note revision, and each gate's stored state */
const digestFor = (flag: string) => {
    const names = FLAG_EVIDENCE[flag].gates ?? [];
    return tabDigest(cards[flag].verdict_digest, noteStamp(JSON.parse(kv.get(`flagnote:${flag}`) ?? 'null')), gateStamps(names, Object.fromEntries(names.map((g) => [g, JSON.parse(kv.get(gateKey(flag, g)) ?? 'null')]))));
};
const nonRateKeys = () => [...kv.keys()].filter((k) => !k.startsWith('flagvote-rate:'));

beforeEach(() => {
    kv.clear();
    audit.length = 0;
    bindings.GOP_ADMIN = fakeKv;
    cards = { [GATED]: card({ flag: GATED }), [PLAIN]: card({ flag: PLAIN, generated_at: new Date().toISOString() }) };
    cards[GATED].generated_at = new Date().toISOString();
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
        const flag = String(u).replace(EVIDENCE_BASE, '').replace('/evidence.json', '');
        return cards[flag] ? Response.json(cards[flag]) : new Response('nope', { status: 404 });
    }));
});

describe('the ready-to-proof emails read what this API stores (utils/flagReadyNotify.ts hasCurrentVote)', () => {
    const stored = (prefix: string) => [...kv.keys()].filter((k) => k.startsWith(prefix)).map((k) => JSON.parse(kv.get(k)!));
    const silenced = (now = Date.now()) => hasCurrentVote(stored(`flagvote:${PLAIN}:`), CARD_DIGEST, now, stored(`flagoverride:${PLAIN}:`));
    test('a vote silences them for 14 days; a withdraw, or a vote on other evidence, does not', async () => {
        expect(silenced()).toBe(false);
        await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'approve', spotcheck: 'ok', digest: await digestFor(PLAIN) });
        expect(silenced()).toBe(true);
        expect(silenced(Date.now() + 15 * DAY)).toBe(false);
        await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'withdraw', digest: await digestFor(PLAIN) });
        expect(silenced()).toBe(false);
        await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'abstain', reason: 'r', digest: await digestFor(PLAIN) });
        expect(hasCurrentVote(stored(`flagvote:${PLAIN}:`), 'e'.repeat(64), Date.now())).toBe(false);
    });
    test('a block silences them at any age, until the owner overrides it', async () => {
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'wrong totals', digest: await digestFor(PLAIN) });
        expect(silenced(Date.now() + 60 * DAY)).toBe(true);
        expect(hasCurrentVote(stored(`flagvote:${PLAIN}:`), 'e'.repeat(64), Date.now())).toBe(true);
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'jack', reason: 'fixed', digest: await digestFor(PLAIN) })).res.status).toBe(200);
        // overridden, it is an ordinary vote again: it counts on this evidence for 14 days, then no longer
        expect(silenced()).toBe(true);
        expect(silenced(Date.now() + 15 * DAY)).toBe(false);
    });
});

describe('POST /admin/api/flag-vote', () => {
    test('only a named owner or reviewer writes; cross-site and unbound are refused', async () => {
        const body = { op: 'vote', flag: PLAIN, decision: 'block', reason: 'r', digest: await digestFor(PLAIN) };
        expect((await call({ adminAuthed: false }, body)).res.status).toBe(401);
        expect((await call(SERVICE, body)).res.status).toBe(403);
        expect((await call({ adminAuthed: true, adminActor: 'admin-cookie' }, body)).res.status).toBe(403);
        expect((await call(OWNER, body, { origin: 'https://evil.example' })).res.status).toBe(403);
        expect((await call(OWNER, { ...body, flag: 'not-a-flag' })).res.status).toBe(400);
        delete bindings.GOP_ADMIN;
        expect((await call(OWNER, body)).res.status).toBe(503);
        expect(kv.size).toBe(0);
    });

    test("a vote is stored per account with the tab's digest and the card's digest", async () => {
        const digest = await digestFor(PLAIN);
        const { res, json } = await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'approve', spotcheck: '3 teams vs ESPN', digest });
        expect(res.status).toBe(200);
        const v = JSON.parse(kv.get(voteKey(PLAIN, 'saiem'))!);
        expect(v).toMatchObject({ decision: 'approve', spotcheck: '3 teams vs ESPN', digest, card_digest: CARD_DIGEST, user: 'saiem', name: 'Saiem' });
        expect(json.vote.ts).toBe(v.ts);
        expect(audit).toEqual([expect.objectContaining({ action: 'flag-vote', ok: true })]);
    });

    test('one current vote per account: a second vote replaces the first, and the log keeps both', async () => {
        const digest = await digestFor(PLAIN);
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'wrong totals', digest });
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'abstain', reason: 'not my area', digest });
        expect([...kv.keys()].filter((k) => k.startsWith(`flagvote:${PLAIN}:`))).toEqual([voteKey(PLAIN, 'jack')]);
        expect(JSON.parse(kv.get(voteKey(PLAIN, 'jack'))!).decision).toBe('abstain');
        expect([...kv.keys()].filter((k) => k.startsWith('flagvote-log:'))).toHaveLength(2);
    });

    test('a vote on evidence that moved since the page was drawn is refused', async () => {
        const digest = await digestFor(PLAIN);
        cards[PLAIN].verdict_digest = 'c'.repeat(64);
        const { res, json } = await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'r', digest });
        expect(res.status).toBe(409);
        expect(json.digest).toBe(await digestFor(PLAIN));
        expect(kv.has(voteKey(PLAIN, 'saiem'))).toBe(false);
    });

    test('the rules on the body: approve needs a spot-check and passing checks; block and abstain need a reason', async () => {
        const digest = await digestFor(GATED);
        expect((await call(OWNER, { op: 'vote', flag: GATED, decision: 'approve', digest })).json.error).toMatch(/spot-check/);
        expect((await call(OWNER, { op: 'vote', flag: GATED, decision: 'block', digest })).json.error).toMatch(/reason/);
        // its gate is not cleared, so an approve is refused; a block is still taken
        const refused = await call(OWNER, { op: 'vote', flag: GATED, decision: 'approve', spotcheck: 's', digest });
        expect(refused.res.status).toBe(409);
        expect(refused.json.error).toMatch(new RegExp(`gate ${GATE} not cleared`));
        expect((await call(OWNER, { op: 'vote', flag: GATED, decision: 'block', reason: 'wait for Saturday', digest })).res.status).toBe(200);
    });

    test('clearing a gate needs a note and stales the votes cast before it', async () => {
        const before = await digestFor(GATED);
        await call(JACK, { op: 'vote', flag: GATED, decision: 'abstain', reason: 'r', digest: before });
        expect((await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true })).json.error).toMatch(/note/);
        expect((await call(JACK, { op: 'gate', flag: GATED, gate: 'nope', cleared: true, note: 'n' })).res.status).toBe(400);
        expect((await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'watched Iowa-Nebraska', link: 'https://x.test/a' })).res.status).toBe(200);
        const after = await digestFor(GATED);
        const v = JSON.parse(kv.get(voteKey(GATED, 'jack'))!);
        expect(voteStatus(v, after, 'passing', Date.now())).toBe('stale');
        // and now the owner can approve
        expect((await call(OWNER, { op: 'vote', flag: GATED, decision: 'approve', spotcheck: 'row counts vs ESPN, 3 games', digest: after })).res.status).toBe(200);
        expect(audit.map((a) => a.action)).toContain('flag-gate');
    });

    test('notes keep every revision and refuse an edit on a stale revision', async () => {
        expect((await call(JACK, { op: 'note', flag: PLAIN, rev: 0, text: 'first' })).json.rev).toBe(1);
        expect((await call(OWNER, { op: 'note', flag: PLAIN, rev: 0, text: 'clobber' })).res.status).toBe(409);
        expect((await call(OWNER, { op: 'note', flag: PLAIN, rev: 1, text: 'second' })).json.rev).toBe(2);
        expect(JSON.parse(kv.get(`flagnote:${PLAIN}:1`)!).text).toBe('first');
        expect(JSON.parse(kv.get(`flagnote:${PLAIN}`)!)).toMatchObject({ rev: 2, text: 'second', by: 'Saiem' });
    });

    test("only the owner overrides, only another person's block, and only with a reason", async () => {
        const digest = await digestFor(PLAIN);
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'wrong totals', digest });
        expect((await call(JACK, { op: 'override', flag: PLAIN, user: 'jack', reason: 'x', digest })).res.status).toBe(403);
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'jack', digest })).res.status).toBe(400);
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'saiem', reason: 'x', digest })).res.status).toBe(400);
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'jack', reason: 'fixed in #660', digest })).res.status).toBe(200);
        const jackVote = JSON.parse(kv.get(voteKey(PLAIN, 'jack'))!);
        expect(jackVote.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(JSON.parse(kv.get(`flagoverride:${PLAIN}:jack`)!)).toMatchObject({ by: 'Saiem', reason: 'fixed in #660', block_ts: jackVote.ts, block_id: jackVote.id });
        expect(audit.map((a) => a.action)).toContain('flag-override');
    });

    test('a gate link must be https; the service account cannot clear a gate or edit a note', async () => {
        for (const link of ['javascript:alert(1)', 'http://x.test/a', 'data:text/html,x']) {
            expect((await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'n', link })).json.error).toMatch(/https/);
        }
        expect((await call(SERVICE, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'n' })).res.status).toBe(403);
        expect((await call(SERVICE, { op: 'note', flag: PLAIN, rev: 0, text: 'x' })).res.status).toBe(403);
        expect(nonRateKeys()).toEqual([]);
    });

    test('content type and size are checked before anything is read', async () => {
        const url = 'https://gameonpaper.com/admin/api/flag-vote';
        const text = await (POST as any)({ locals: OWNER, request: new Request(url, { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } }), url: new URL(url) });
        expect(text.status).toBe(415);
        const big = await call(OWNER, { op: 'note', flag: PLAIN, rev: 0, text: 'x'.repeat(70 * 1024) });
        expect(big.res.status).toBe(413);
    });

    test('a withdraw is stored, is no longer a verdict, and leaves no block to override', async () => {
        const digest = await digestFor(PLAIN);
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'wrong totals', digest });
        expect((await call(JACK, { op: 'vote', flag: PLAIN, decision: 'withdraw', digest })).res.status).toBe(200);
        expect(JSON.parse(kv.get(voteKey(PLAIN, 'jack'))!).decision).toBe('withdraw');
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'jack', reason: 'x', digest })).res.status).toBe(400);
    });

    test('an E1 warn approve is refused until the note names the producer and the date', async () => {
        cards[PLAIN].checks.E1 = { status: 'warn', reason: 'current season empty' };
        let digest = await digestFor(PLAIN);
        expect((await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'approve', spotcheck: 's', digest })).json.error).toMatch(/known-lag caveat/);
        await call(OWNER, { op: 'note', flag: PLAIN, rev: 0, text: 'lag', lag: { producer: 'cfb-data nightly', expected: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10) } });
        digest = await digestFor(PLAIN);
        expect((await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'approve', spotcheck: 's', digest })).res.status).toBe(200);
    });

    test('the history is per flag, newest first, and keeps each note revision in full', async () => {
        await call(JACK, { op: 'note', flag: PLAIN, rev: 0, text: 'one' });
        await new Promise((r) => setTimeout(r, 5));
        await call(JACK, { op: 'note', flag: PLAIN, rev: 1, text: 'two' });
        await call(JACK, { op: 'note', flag: GATED, rev: 0, text: 'other flag' });
        const { readLog } = await import('../src/utils/flagVotes');
        const log = await readLog(fakeKv as unknown as KVNamespace, PLAIN);
        expect(log.map((e) => e.text)).toEqual(['two', 'one']);
    });

    test("a block stands through a note edit until its author withdraws it or the owner overrides it (security review M1)", async () => {
        const kvNs = fakeKv as unknown as KVNamespace;
        const state = async () => {
            const st = await readFlag(kvNs, PLAIN, []);
            return tally({ card: cards[PLAIN], digest: await digestFor(PLAIN), gates: {}, note: st.note, votes: st.votes, overrides: st.overrides, owner: 'saiem', now: Date.now() });
        };
        await call(JACK, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'wrong totals', digest: await digestFor(PLAIN) });
        await call(OWNER, { op: 'note', flag: PLAIN, rev: 0, text: 'first' });
        // a save that changes nothing is not a revision
        expect((await call(OWNER, { op: 'note', flag: PLAIN, rev: 1, text: 'first' })).json).toMatchObject({ rev: 1, unchanged: true });
        await call(OWNER, { op: 'note', flag: PLAIN, rev: 1, text: 'second' });
        const digest = await digestFor(PLAIN);
        expect((await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'approve', spotcheck: '3 teams vs ESPN', digest })).res.status).toBe(200);
        let t = await state();
        expect(t.votes.find((v) => v.user === 'jack')!.status).toBe('stale');
        expect(t.state).toBe('ready for votes');
        expect(t.openBlocks.map((v) => v.user)).toEqual(['jack']);
        // the owner can override the stale block in writing, and then it is approved
        expect((await call(OWNER, { op: 'override', flag: PLAIN, user: 'jack', reason: 'fixed in rev 2', digest })).res.status).toBe(200);
        t = await state();
        expect(t.state).toBe('approved');
    });

    test('a gate cleared again with a different note stales the votes; the same gate write changes nothing', async () => {
        await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'watched Iowa-Nebraska' });
        const d1 = await digestFor(GATED);
        expect((await call(OWNER, { op: 'vote', flag: GATED, decision: 'approve', spotcheck: 's', digest: d1 })).res.status).toBe(200);
        expect((await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'watched Iowa-Nebraska' })).json.unchanged).toBe(true);
        expect(await digestFor(GATED)).toBe(d1);
        await new Promise((r) => setTimeout(r, 5));
        await call(JACK, { op: 'gate', flag: GATED, gate: GATE, cleared: true, note: 'different game' });
        const d2 = await digestFor(GATED);
        expect(d2).not.toBe(d1);
        expect(voteStatus(JSON.parse(kv.get(voteKey(GATED, 'saiem'))!), d2, 'passing', Date.now())).toBe('stale');
        expect(gateStates([GATE], { [GATE]: JSON.parse(kv.get(gateKey(GATED, GATE))!) })).toEqual({ [GATE]: true });
    });

    test('each account gets a bounded number of writes per window', async () => {
        const digest = await digestFor(PLAIN);
        for (let i = 0; i < WRITE_LIMIT.perWindow; i++) {
            expect((await call(JACK, { op: 'vote', flag: PLAIN, decision: 'abstain', reason: `r${i}`, digest })).res.status).toBe(200);
        }
        expect((await call(JACK, { op: 'vote', flag: PLAIN, decision: 'abstain', reason: 'one more', digest })).res.status).toBe(429);
        expect((await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'abstain', reason: 'mine', digest })).res.status).toBe(200);
    });

    test('a card of the wrong shape is no card', async () => {
        cards[PLAIN] = { flag: PLAIN } as unknown as Card;
        expect((await call(OWNER, { op: 'vote', flag: PLAIN, decision: 'block', reason: 'r', digest: 'x' })).json.error).toMatch(/no evidence card/);
    });
});
