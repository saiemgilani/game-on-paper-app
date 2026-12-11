import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The nightly Stripe check and the daily digest (resources/dailyDigest.ts), against an in-memory KV and a fake
// Stripe, API host and Discord on fetch. Nothing reaches a network.
const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memKV, SESSION } from './helpers/memKV';
import { digestMessage, logText, reconcile, recordCronFailure, runDailyDigest, runStripeCheck, STRIPE_CHECK_KEY, type HostDigest, type StripeCheck } from '../src/resources/dailyDigest';
import { GRACE_MS, subscriptionState } from '../src/utils/billing';

const NOW = Date.UTC(2026, 11, 12, 9, 0);
const NOW_S = NOW / 1000;
const DAY_S = 86_400;
const HOOK = 'https://discord.com/api/webhooks/123456789012345678/' + 'h'.repeat(60);
const END = NOW_S + 30 * DAY_S;
/** The expiry the webhook stores for a subscription paid to END. */
const PAID_TO = new Date(END * 1000 + GRACE_MS).toISOString();
const iso = (days: number) => new Date(NOW + days * DAY_S * 1000).toISOString();

const sub = (id: string, email: string | null, o: Partial<{ status: string; key: string; invoice: string; created: number; canceled_at: number | null }> = {}) => ({
    id, status: o.status ?? 'active', customer: `cus_${id.slice(4)}`, created: o.created ?? NOW_S - 90 * DAY_S, canceled_at: o.canceled_at ?? null,
    metadata: email === null ? {} : { gop_email: email },
    latest_invoice: { id: 'in_1', status: o.invoice ?? 'paid' },
    items: { data: [{ current_period_start: NOW_S - DAY_S, current_period_end: END, price: { id: 'price_x', lookup_key: o.key ?? 'gop_plus_annual' } }] },
});
const hold = { refunds: ['ch_1'], disputes: [], lost: [], closed: [], refundedAt: 1 };

/** Stripe's subscriptions and the stored rows, one address per case. */
const SUBS = [
    sub('sub_ok', 'ok@x.org'),
    sub('sub_paid', 'paid@x.org', { created: NOW_S - 3600 }),
    sub('sub_gone', 'gone@x.org', { status: 'canceled', key: 'gop_pro_monthly', canceled_at: NOW_S - 7200 }),
    sub('sub_held', 'held@x.org'),
    sub('sub_due', 'due@x.org', { invoice: 'open' }),
    sub('sub_other', null),  // not Checkout's: another product on the same account
];
const ROWS: Record<string, unknown> = {
    'ok@x.org': { tier: 'plus', expires: PAID_TO, sub: 'sub_ok' },
    'gone@x.org': { tier: 'pro', expires: iso(10), sub: 'sub_gone' },
    'held@x.org': { tier: 'plus', expires: PAID_TO, sub: 'sub_held' },
    'lost@x.org': { tier: 'plus', expires: iso(20), sub: 'sub_lost' },
    'comp@x.org': { tier: 'analyst', expires: iso(200) },
    'old@x.org': { tier: 'plus', expires: iso(-5), sub: 'sub_old' },
};
const states = (holds: Record<string, string> = { sub_held: 'refund ch_1' }) =>
    SUBS.filter((s) => s.metadata.gop_email).map(subscriptionState).map((s) => ({ ...s, hold: holds[s.id] ?? null }));
const rows = () => new Map(Object.entries(ROWS));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const k of Object.keys(secrets)) delete secrets[k]; SESSION.m.clear(); });

describe('reconcile: Stripe against the stored rows, by the rule the webhook applies', () => {
    test('paid without access, access without payment, hand-made access; a matching row and an unpaid renewal are neither', () => {
        const r = reconcile(states(), rows(), { now: NOW, allSubs: true, allRows: true });
        expect(r.paidNoAccess).toEqual([{ sub: 'sub_paid', customer: 'cus_paid', why: 'active in Stripe, no live plus access' }]);
        expect(r.accessNoPayment).toEqual([
            { sub: 'sub_gone', customer: 'cus_gone', why: `canceled in Stripe, access to ${iso(10).slice(0, 10)}` },
            { sub: 'sub_held', customer: 'cus_held', why: `active, held (refund ch_1) in Stripe, access to ${PAID_TO.slice(0, 10)}` },
            { sub: 'sub_lost', customer: null, why: `not listed in Stripe, access to ${iso(20).slice(0, 10)}` },
        ]);
        expect(r.outOfStep).toEqual([]);
        expect(r.handMade).toBe(1);
        expect(JSON.stringify(r)).not.toContain('@');  // ids, never an address
    });

    test('what was not read is not judged', () => {
        // Stripe's list was cut: a subscription missing from it may only be on a later page
        const cut = reconcile(states(), rows(), { now: NOW, allSubs: false, allRows: true });
        expect(cut.accessNoPayment.map((m) => m.sub)).toEqual(['sub_gone', 'sub_held']);
        // the rows were cut: an address with no row read may have one
        const some = rows();
        some.delete('ok@x.org');
        const part = reconcile(states(), some, { now: NOW, allSubs: true, allRows: false });
        expect(part.paidNoAccess).toEqual([]);
        // every row read and none stored: that is paid without access
        expect(reconcile(states(), some, { now: NOW, allSubs: true, allRows: true }).paidNoAccess.map((m) => m.sub)).toEqual(['sub_ok', 'sub_paid']);
    });

    test('access that is there but is not what Stripe pays for is out of step: a missed upgrade, a missed renewal', () => {
        const subs = [sub('sub_up', 'up@x.org', { key: 'gop_analyst_monthly' }), sub('sub_late', 'late@x.org'), sub('sub_ok', 'ok@x.org')].map(subscriptionState);
        const stored = new Map<string, unknown>([
            ['up@x.org', { tier: 'pro', expires: PAID_TO, sub: 'sub_up' }],     // pays for Analyst, has Pro
            ['late@x.org', { tier: 'plus', expires: iso(2), sub: 'sub_late' }],  // renewed in Stripe, the row ends in two days
            ['ok@x.org', ROWS['ok@x.org']],
        ]);
        const r = reconcile(subs, stored, { now: NOW, allSubs: true, allRows: true });
        expect(r.paidNoAccess).toEqual([]);
        expect(r.accessNoPayment).toEqual([]);
        expect(r.outOfStep).toEqual([
            { sub: 'sub_up', customer: 'cus_up', why: `the row has pro to ${PAID_TO.slice(0, 10)}; Stripe: sub_up active: analyst to ${PAID_TO.slice(0, 10)}` },
            { sub: 'sub_late', customer: 'cus_late', why: `the row has plus to ${iso(2).slice(0, 10)}; Stripe: sub_late active: plus to ${PAID_TO.slice(0, 10)}` },
        ]);
    });

    test('an out-of-step row names the subscription whose part would change, not the first listed', () => {
        const subs = [sub('sub_old', 'two@x.org', { status: 'canceled' }), sub('sub_now', 'two@x.org', { key: 'gop_analyst_monthly' })].map(subscriptionState);
        const stored = new Map<string, unknown>([['two@x.org', { tier: 'pro', expires: PAID_TO, sub: 'sub_now' }]]);
        const r = reconcile(subs, stored, { now: NOW, allSubs: true, allRows: true });
        expect(r.outOfStep.map((m) => m.sub)).toEqual(['sub_now']);
    });

    test('without its hold a refunded subscription reads as paid for', () => {
        expect(reconcile(states({}), rows(), { now: NOW, allSubs: true, allRows: true }).accessNoPayment.map((m) => m.sub)).toEqual(['sub_gone', 'sub_lost']);
    });
});

describe('runStripeCheck', () => {
    /** A fake Stripe serving `subs`, `per` to a page; every request it got. */
    function stripe(status = 200, subs: any[] = SUBS, per = 2) {
        const calls: { url: URL; method: string }[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            calls.push({ url, method: init?.method ?? 'GET' });
            expect(url.origin).toBe('https://api.stripe.com');
            if (status !== 200) return Response.json({ error: { message: 'no permission for buyer@example.com' } }, { status });
            const from = subs.findIndex((s) => s.id === url.searchParams.get('starting_after')) + 1;
            return Response.json({ data: subs.slice(from, from + per), has_more: from + per < subs.length });
        });
        return calls;
    }
    const env = () => ({ SESSION, GOP_ADMIN: memKV() }) as any;
    beforeEach(async () => {
        secrets.STRIPE_SECRET_KEY = 'rk_test_only';
        for (const [email, row] of Object.entries(ROWS)) await SESSION.put(`pro:ent:${email}`, JSON.stringify(row));
        await SESSION.put('bill:hold:sub_held', JSON.stringify(hold));
    });

    test('reads every page with GET alone, writes nothing but its own result, and stores what it found', async () => {
        const calls = stripe();
        const before = JSON.stringify([...SESSION.m]);
        const e = env();
        const check = await runStripeCheck(e, NOW);
        expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET']);
        expect(calls.map((c) => c.url.searchParams.get('starting_after'))).toEqual([null, 'sub_paid', 'sub_held']);
        expect(calls.every((c) => c.url.pathname === '/v1/subscriptions' && c.url.searchParams.get('status') === 'all')).toBe(true);
        expect(JSON.stringify([...SESSION.m])).toBe(before);
        expect(check).toMatchObject({ at: NOW, paying: 4, started: 1, canceled: 1, handMade: 1, partial: false, outOfStep: [] });
        expect(check.error).toBeUndefined();
        expect(check.paidNoAccess.map((m) => m.sub)).toEqual(['sub_paid']);
        expect(check.accessNoPayment.map((m) => m.sub)).toEqual(['sub_gone', 'sub_held', 'sub_lost']);
        expect(await e.GOP_ADMIN.get(STRIPE_CHECK_KEY, 'json')).toEqual(check);
    });

    test('no Stripe key: "not set up", and Stripe is never called', async () => {
        delete secrets.STRIPE_SECRET_KEY;
        const calls = stripe();
        const e = env();
        const check = await runStripeCheck(e, NOW);
        expect(check).toMatchObject({ error: 'not set up: STRIPE_SECRET_KEY is not set', paying: 0, paidNoAccess: [], accessNoPayment: [] });
        expect(calls).toEqual([]);
        expect(await e.GOP_ADMIN.get(STRIPE_CHECK_KEY, 'json')).toEqual(check);
    });

    test('Stripe refusing the key is the result, with no address in it; no admin KV is not a failure', async () => {
        stripe(403);
        const check = await runStripeCheck({ SESSION } as any, NOW);
        expect(check.error).toMatch(/403/);
        expect(check.error).not.toContain('@');
        expect(check.accessNoPayment).toEqual([]);  // nothing is judged from a list that was not read
        // Stripe's own 503 is an outage: it is not reported as a missing key
        stripe(503);
        const out = await runStripeCheck(env(), NOW);
        expect(out.error).toMatch(/503/);
        expect(out.error).not.toMatch(/not set up/);
    });

    test('KV failing never stops the check: what it could not read is not judged, and the result says partial', async () => {
        stripe();
        const real = SESSION.get.bind(SESSION);
        const failing = (bad: (k: string | string[]) => boolean) => vi.spyOn(SESSION, 'get')
            .mockImplementation(async (k: string | string[], t?: string) => { if (bad(k)) throw new Error('kv'); return real(k, t); });
        // the entitlement rows (read 100 to an operation): no listed address is judged; one with no row at all still is
        let spy = failing((k) => Array.isArray(k));
        let check = await runStripeCheck(env(), NOW);
        expect(check).toMatchObject({ partial: true, accessNoPayment: [], handMade: 0 });
        expect(check.paidNoAccess.map((m) => m.sub)).toEqual(['sub_paid']);
        spy.mockRestore();
        // one hold: that customer is left out, not read as paid for and not read as "not listed"
        spy = failing((k) => k === 'bill:hold:sub_held');
        check = await runStripeCheck(env(), NOW);
        expect(check.partial).toBe(true);
        expect(check.accessNoPayment.map((m) => m.sub)).toEqual(['sub_gone', 'sub_lost']);
        spy.mockRestore();
        // a listing: no holds known, or no rows known. The result is still stored.
        const list = SESSION.list.bind(SESSION);
        for (const prefix of ['bill:hold:', 'pro:ent:']) {
            const down = vi.spyOn(SESSION, 'list').mockImplementation(async (o: any) => { if (o?.prefix === prefix) throw new Error('kv'); return list(o); });
            const e = env();
            check = await runStripeCheck(e, NOW);
            expect(check.partial).toBe(true);
            expect(check.error).toBeUndefined();
            expect(await e.GOP_ADMIN.get(STRIPE_CHECK_KEY, 'json')).toEqual(check);
            // without the rows, or without knowing who is held (a refunded customer would read as paid for), nobody is judged
            expect(check).toMatchObject({ paidNoAccess: [], accessNoPayment: [], outOfStep: [] });
            down.mockRestore();
        }
    });

    test('past a cap the result is partial, and only what was read is judged', async () => {
        // Stripe never runs out of pages: 20 are read, and a row whose subscription was not among them is not flagged
        const calls: string[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
            calls.push(String(input));
            return Response.json({ data: [sub(`sub_p${calls.length}`, `p${calls.length}@x.org`)], has_more: true });
        });
        let check = await runStripeCheck(env(), NOW);
        expect(calls).toHaveLength(20);
        expect(check).toMatchObject({ partial: true, accessNoPayment: [] });
        expect(check.paidNoAccess).toHaveLength(20);

        // 701 more entitlement rows, named after the six (KV lists by name): 700 rows are read in all
        stripe();
        for (let i = 0; i < 701; i++) await SESSION.put(`pro:ent:z${i}@x.org`, JSON.stringify({ tier: 'analyst', expires: iso(30) }));
        const gets = vi.spyOn(SESSION, 'get');
        check = await runStripeCheck(env(), NOW);
        expect(check.partial).toBe(true);
        expect(check.handMade).toBe(695);  // the 700 read: the six above (one hand-made) and 694 of these
        expect(gets.mock.calls.filter(([k]) => Array.isArray(k)).map(([k]) => k.length)).toEqual([100, 100, 100, 100, 100, 100, 100]);
        gets.mockRestore();

        // 101 held subscriptions with live rows: 100 holds are read, and the customer past them is left out
        SESSION.m.clear();
        const held = Array.from({ length: 101 }, (_, i) => sub(`sub_h${i}`, `h${i}@x.org`));
        for (const s of held) {
            await SESSION.put(`bill:hold:${s.id}`, JSON.stringify(hold));
            await SESSION.put(`pro:ent:${s.metadata.gop_email}`, JSON.stringify({ tier: 'plus', expires: PAID_TO, sub: s.id }));
        }
        stripe(200, held, 100);
        check = await runStripeCheck(env(), NOW);
        expect(check.partial).toBe(true);
        expect(check.accessNoPayment).toHaveLength(100);
        expect(check.paidNoAccess).toEqual([]);
    });
});

describe('the digest', () => {
    const host: HostDigest = {
        signins: { ok: 41, failed: 3 }, new_customers: 2, first_signins: 5,
        errors: [{ message: 'TypeError: x is undefined for coach@example.edu', service: 'astro', n: 12 }],
        cron_failed: [{ message: 'prediction snapshot cfb: boom', n: 2 }],
        slow: [{ route: '/cfb/game/[id]', n: 160, p95_ms: 2283 }],
    };
    const check: StripeCheck = {
        at: NOW, paying: 57, started: 2, canceled: 1, handMade: 4, partial: false,
        paidNoAccess: [{ sub: 'sub_paid', customer: 'cus_paid', why: 'active in Stripe, no live plus access' }], accessNoPayment: [],
    };
    const at = NOW + 4 * 3600_000;

    test('every part, on one screen, with no address and nothing Discord would format or ping', () => {
        const text = digestMessage({ now: at, host, check, inbox: { open: 7, fresh: 3 } });
        expect(text.split('\n')).toEqual([
            '**Game on Paper daily digest** · 24 hours to 2026-12-12 13:00 UTC',
            '**Customers:** 2 new · 5 first seen at sign-in · sign-ins: 41 ok, 3 failed attempts',
            '**Subscriptions:** 57 active or trialing · 2 started, 1 canceled or set to cancel in the day to the check (09:00 UTC) · 4 with hand-made access',
            '**Inbox:** 7 open (3 new)',
            '**Paid without access (1):**',
            '• `sub_paid`: active in Stripe, no live plus access',
            '**Access without payment:** none',
            '**Row out of step with Stripe:** none',
            '**Failed scheduled jobs (Worker cron):**',
            '• 2× `prediction snapshot cfb: boom`',
            '**Top errors:**',
            '• 12× `astro`: `TypeError: x is undefined for [Filtered]`',
            '**Slowest routes (p95):**',
            '• `/cfb/game/[id]`: 2283 ms over 160 requests',
        ]);
        expect(text).not.toContain('cus_');  // a customer id names a paying person: the subscription id is enough
    });

    test('log text reaches Discord without an address, an IP address, a token or a query value', () => {
        const text = digestMessage({ now: at, check: null, inbox: null, host: { ...host,
            errors: [{ service: 'client', n: 1, message: 'GET /pro/auth?token=abc123def456&email=a%40b.org failed for 203.0.113.9 and 2001:db8::8a2e:370:7334' }],
            cron_failed: [{ n: 1, message: 'the daily digest: Bearer abcdefgh12345678 ' + 'sk_' + 'live_abcdefghij1234 `x`' }] } });
        for (const leak of ['abc123def456', 'b.org', '203.0.113.9', '2001:db8', 'abcdefgh12345678', 'sk_live', '`x`']) expect(text).not.toContain(leak);
        expect(text).toContain('GET /pro/auth?[Filtered] failed for [Filtered] and [Filtered]');
        // a query string goes whole, whatever its parameters are called; short IPv6 forms; a clock time stays
        expect(logText('GET /cb?4f9a8b7c6d5e then /x?')).toBe('GET /cb?[Filtered] then /x?');  // a value with no name
        expect(logText('GET /x?ref=jane.doe&uid=abc123 from 2a02::1, ::1 and fe80::1ff:fe23:4567:890a at 12:30:45')).toBe('GET /x?[Filtered] from [Filtered], [Filtered] and [Filtered] at 12:30:45');
        // scrubbed before it is cut, and cut by code point
        expect(logText(`${'x'.repeat(100)} mail jane.doe%40gmail.com now`, 120)).toBe(`${'x'.repeat(100)} mail [Filtered] now`);
        expect(logText('😀'.repeat(9), 5)).toBe('😀'.repeat(5));
        expect(logText('a\nb `c` '.repeat(40), 30)).toBe('a b  c  a b  c  a b  c  a b  c');
    });

    test('a missing source reads as unavailable or not run, never as zero', () => {
        const none = digestMessage({ now: at, host: null, check: null, inbox: null });
        expect(none).toContain('**Site numbers:** unavailable (the API host did not answer)');
        expect(none).toContain('the Stripe check has not run yet');
        expect(none).toContain('**Inbox:** unavailable');
        expect(none).not.toMatch(/Top errors|\b0 new/);
        const partly = digestMessage({ now: at, host: { ...host, signins: null, new_customers: null, first_signins: null, errors: null, slow: [], cron_failed: [] }, check: { ...check, error: 'not set up: STRIPE_SECRET_KEY is not set' }, inbox: { open: 0, fresh: 0 } });
        expect(partly).toContain('**Customers:** unavailable (the sign-in log is not set up, or its read failed)');
        expect(partly).toContain('**Subscriptions:** no Stripe check result (not set up: STRIPE_SECRET_KEY is not set)');
        expect(partly).toContain('**Top errors:**\n• unavailable');
        expect(partly).toContain('**Slowest routes (p95):**\n• none');
        expect(partly).not.toContain('Paid without access');
    });

    test('a stale or partial check says so, long lists are cut, and the message fits Discord', () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ sub: `sub_${i}`, customer: null, why: 'canceled in Stripe, access to 2027-01-01' }));
        const text = digestMessage({ now: NOW + 3 * 86_400_000, host, check: { ...check, partial: true, accessNoPayment: many }, inbox: null });
        expect(text).toContain('(last ran 2026-12-12, 09:00 UTC)');
        // last night's check failed, so the stored one is yesterday's: 28 hours old at the digest, and said to be
        expect(digestMessage({ now: NOW + 28 * 3600_000, host, check, inbox: null })).toContain('(last ran 2026-12-12, 09:00 UTC)');
        expect(digestMessage({ now: NOW + 28 * 3600_000, host, check: { ...check, error: 'stripe GET subscriptions 500' }, inbox: null }))
            .toContain('no Stripe check result (last ran 2026-12-12, stripe GET subscriptions 500)');
        expect(digestMessage({ now: at, host, check, inbox: null })).not.toContain('last ran');
        expect(text).toContain('partial: a cap was hit or a read failed');
        expect(text).toContain('**Access without payment (40):**');
        expect(text).toContain('**Paid without access (1):**');
        expect(text).toContain('**Row out of step with Stripe:** none in what was read');  // partial: "none" would claim too much
        expect(text).toContain('• and 35 more');
        const long = digestMessage({ now: at, host: { ...host, errors: Array.from({ length: 5 }, (_, i) => ({ message: `${i}`.repeat(400), service: 's'.repeat(400), n: 1 })),
            slow: Array.from({ length: 5 }, () => ({ route: 'r'.repeat(400), n: 1, p95_ms: 1 })), cron_failed: Array.from({ length: 5 }, () => ({ message: 'c'.repeat(400), n: 1 })) },
            check: { ...check, paidNoAccess: many, accessNoPayment: many }, inbox: { open: 7, fresh: 3 } });
        // whole lines are dropped from the end: the counts stay, and no code mark is left open
        expect(long.length).toBeLessThanOrEqual(2000);
        expect(long).toContain('**Inbox:** 7 open (3 new)');
        expect(long).toContain('**Failed scheduled jobs (Worker cron):**');
        expect(long).toMatch(/\n… \d+ more lines did not fit$/);
        expect((long.match(/`/g) ?? []).length % 2).toBe(0);
    });

    function world(discord = 204) {
        const posts: any[] = [];
        const calls: string[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            calls.push(url);
            if (url === HOOK) { posts.push(JSON.parse(String(init?.body))); return new Response(null, { status: discord }); }
            expect(url).toBe('https://api.test/gop/admin/digest');
            expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
            return Response.json(host);
        });
        return { posts, calls };
    }
    const env = async () => {
        const GOP_ADMIN = memKV();
        await GOP_ADMIN.put(STRIPE_CHECK_KEY, JSON.stringify(check));
        await GOP_ADMIN.put('feedback:1234567890', JSON.stringify({ id: '1234567890', created_at: '2026-12-10', status: 'new' }));
        await GOP_ADMIN.put('feedback:1234567891', JSON.stringify({ id: '1234567891', created_at: '2026-12-09', status: 'in-progress' }));
        await GOP_ADMIN.put('feedback:1234567892', JSON.stringify({ id: '1234567892', created_at: '2026-12-08', status: 'shipped' }));
        return { GOP_ADMIN, PYTHON_HTTP_URL: 'https://api.test', GOP_INGEST_KEY: 'ingest-key', DISCORD_ALERT_WEBHOOK_URL: HOOK } as any;
    };

    test('one post to the alert webhook, from the API host, the stored check and the inbox', async () => {
        const { posts } = world();
        expect(await runDailyDigest(await env(), at)).toBe('sent');
        expect(posts).toHaveLength(1);
        expect(posts[0].allowed_mentions).toEqual({ parse: [] });
        expect(posts[0].content).toContain('**Customers:** 2 new');
        expect(posts[0].content).toContain('57 active or trialing');
        expect(posts[0].content).toContain('**Inbox:** 2 open (1 new)');
    });

    test('no webhook: nothing is read or posted. Discord refusing it: the task fails', async () => {
        const quiet = world();
        expect(await runDailyDigest({ ...(await env()), DISCORD_ALERT_WEBHOOK_URL: 'not a webhook' }, at)).toBe('unset');
        expect(quiet.calls).toEqual([]);
        world(500);
        await expect(runDailyDigest(await env(), at)).rejects.toThrow(/HTTP 500/);
    });

    test('a stored check or an inbox that could not be read is said, not shown as never run or as zero', async () => {
        const { posts } = world();
        const e = await env();
        vi.spyOn(e.GOP_ADMIN, 'get').mockRejectedValue(new Error('kv'));
        expect(await runDailyDigest(e, at)).toBe('sent');
        expect(posts[0].content).toContain('**Subscriptions:** no Stripe check result (the stored result could not be read)');
        expect(posts[0].content).toContain('**Inbox:** unavailable');
    });

    test('more inbox keys than one listing holds: unavailable, never a count of the first 1,000', async () => {
        const { posts } = world();
        const e = await env();
        for (let i = 0; i < 1001; i++) await e.GOP_ADMIN.put(`feedback:${100000 + i}`, JSON.stringify({ status: 'new' }));
        expect(await runDailyDigest(e, at)).toBe('sent');
        expect(posts[0].content).toContain('**Inbox:** unavailable');
    });

    test('the API host and the admin KV missing: the digest still posts, saying so', async () => {
        const { posts } = world();
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input) !== HOOK) throw new Error('down');
            posts.push(JSON.parse(String(init?.body)));
            return new Response(null, { status: 204 });
        });
        expect(await runDailyDigest({ PYTHON_HTTP_URL: 'https://api.test', DISCORD_ALERT_WEBHOOK_URL: HOOK } as any, at)).toBe('sent');
        expect(posts[0].content).toContain('**Site numbers:** unavailable');
        expect(posts[0].content).toContain('has not run yet');
    });
});

describe('recordCronFailure', () => {
    test('one error_log row with service cron, the address taken out; off with telemetry; never throws', async () => {
        const sent: any[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(String(input)).toBe('https://api.test/gop/ingest');
            expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
            sent.push(...JSON.parse(String(init?.body)).events);
            return Response.json({ ok: true }, { status: 202 });
        });
        const env = { PYTHON_HTTP_URL: 'https://api.test', GOP_INGEST_KEY: 'ingest-key' } as any;
        await recordCronFailure(env, 'the daily digest', new Error('no mail to coach@example.edu'));
        expect(sent).toEqual([{ table: 'error_log', row: { service: 'cron', level: 'error', message: 'the daily digest: Error: no mail to [Filtered]', stack: null, path: null, game_id: null, context: null } }]);
        await recordCronFailure({ ...env, TELEMETRY_ENABLED: '0' }, 'x', 'y');
        await recordCronFailure({ GOP_INGEST_KEY: 'ingest-key' } as any, 'x', 'y');
        expect(sent).toHaveLength(1);
        vi.stubGlobal('fetch', async () => { throw new Error('down'); });
        await expect(recordCronFailure(env, 'x', 'y')).resolves.toBeUndefined();
    });
});
