import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// The mail a stranger can make GoP send (ClaudeCowork data/2026-12-06-capacity-abuse/gop-api.md): sign-in links capped
// per address per day and both kinds under a daily budget (resources/pro.ts), and Turnstile on both forms
// (utils/turnstile.ts). In memory: R2 is memR2, siteverify a stub.
const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';
import { claimDataReportSlot, claimLoginSend, claimMailBudget, DATA_REPORTS_PER_DAY, releaseDataReportSlot, LOGIN_LINKS_PER_DAY, MAIL_BUDGETS } from '../src/resources/pro';
import { verifyTurnstile } from '../src/utils/turnstile';
import PricingPage from '../src/pages/pricing.astro';
import LoginPage from '../src/pages/pro/login.astro';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 6, 12);

beforeEach(() => {
    PRO_BUCKET.m.clear();
    PRO_BUCKET.lag = 0;
    SESSION.m.clear();
});
afterEach(() => {
    for (const k of Object.keys(secrets)) delete secrets[k];
    delete memEnv.MAIL_CAP_SIGNIN;
    delete memEnv.MAIL_CAP_PRICING;
    delete memEnv.RESEND_API_KEY;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const counter = async (key: string) => {
    const o = await PRO_BUCKET.get(key);
    return o ? ((await o.json()) as { n: number }).n : 0;
};
const budgetUsed = () => counter('auth/budget/signin.json');

describe('data report slots', () => {
    test('spent is told apart from busy, and a refused report gives its slot back', async () => {
        for (let i = 0; i < DATA_REPORTS_PER_DAY; i++) expect(await claimDataReportSlot(T0)).toBe('taken');
        expect(await claimDataReportSlot(T0)).toBe('spent');
        await releaseDataReportSlot(T0);
        expect(await claimDataReportSlot(T0)).toBe('taken');
        PRO_BUCKET.m.clear();
        await releaseDataReportSlot(T0);  // never below zero
        expect(await counter('auth/budget/data-report.json')).toBe(0);
        vi.spyOn(PRO_BUCKET, 'put').mockRejectedValue(new Error('429 Too Many Requests'));
        expect(await claimDataReportSlot(T0)).toBe('busy');
    }, 15_000);
});

describe('sign-in links', () => {
    test('a second link in the same minute is refused before it takes a day slot or budget', async () => {
        expect(await claimLoginSend('a@x.org', T0)).toBe(true);
        expect(await claimLoginSend('a@x.org', T0 + 30_000)).toBe(false);
        expect(await budgetUsed()).toBe(1);
        expect(await claimLoginSend('a@x.org', T0 + MIN)).toBe(true);
    });

    test(`${LOGIN_LINKS_PER_DAY} a day per address, refused past that without spending the budget; a fresh count at 00:00 UTC`, async () => {
        const late = Date.UTC(2026, 11, 6, 23, 50);
        for (let i = 0; i < LOGIN_LINKS_PER_DAY; i++) expect(await claimLoginSend('a@x.org', late + i * MIN), `link ${i + 1}`).toBe(true);
        expect(await claimLoginSend('a@x.org', late + 6 * MIN)).toBe(false);  // 23:56, the day's five are spent
        expect(await budgetUsed()).toBe(LOGIN_LINKS_PER_DAY);
        expect(await claimLoginSend('b@x.org', late + 6 * MIN)).toBe(true);   // another address is apart
        expect(await claimLoginSend('a@x.org', Date.UTC(2026, 11, 7, 0, 1))).toBe(true);
    });

    test('an R2 error refuses the link instead of throwing', async () => {
        const put = vi.spyOn(PRO_BUCKET, 'put').mockRejectedValueOnce(new Error('429 Too Many Requests'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await claimLoginSend('a@x.org', T0)).toBe(false);
        const get = vi.spyOn(PRO_BUCKET, 'get').mockRejectedValueOnce(new Error('429 Too Many Requests'));
        expect(await claimLoginSend('b@x.org', T0)).toBe(true);   // one 429 on a counter: a lost race, tried again
        get.mockRejectedValue(new Error('429 Too Many Requests'));
        expect(await claimLoginSend('c@x.org', T0)).toBe(false);  // every try fails: refused
        put.mockRestore(); get.mockRestore(); warn.mockRestore();
    }, 20_000);

    test('MAIL_CAP_* takes a whole number only; anything else is the default, with a warning', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (const v of [' ', 'abc', '-1', '2.5']) {
            PRO_BUCKET.m.clear();
            memEnv.MAIL_CAP_PRICING = v;
            const got = [];
            for (let i = 0; i <= MAIL_BUDGETS.pricing; i++) got.push(await claimMailBudget('pricing', T0));
            expect(got.filter(Boolean).length, JSON.stringify(v)).toBe(MAIL_BUDGETS.pricing);
        }
        expect(warn.mock.calls.some(([m]) => String(m).includes('MAIL_CAP_PRICING is not a whole number'))).toBe(true);
        warn.mockRestore();
    });

    test('all addresses together stay within the sign-in budget', async () => {
        memEnv.MAIL_CAP_SIGNIN = '3';
        const got = [];
        for (let i = 0; i < 5; i++) got.push(await claimLoginSend(`u${i}@x.org`, T0));
        expect(got).toEqual([true, true, true, false, false]);
    });
});

describe('mail budgets', () => {
    test(`pricing: ${MAIL_BUDGETS.pricing} a day by default, MAIL_CAP_PRICING overrides`, async () => {
        for (let i = 0; i < MAIL_BUDGETS.pricing; i++) expect(await claimMailBudget('pricing', T0)).toBe(true);
        expect(await claimMailBudget('pricing', T0)).toBe(false);
        expect(await claimMailBudget('signin', T0)).toBe(true);  // its own budget
        PRO_BUCKET.m.clear();
        memEnv.MAIL_CAP_PRICING = '2';
        expect([await claimMailBudget('pricing', T0), await claimMailBudget('pricing', T0), await claimMailBudget('pricing', T0)])
            .toEqual([true, true, false]);
        memEnv.MAIL_CAP_PRICING = '0';  // a stop
        vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
        expect(await claimMailBudget('signin', T0)).toBe(true);
        expect(await claimMailBudget('pricing', T0 + 86_400_000)).toBe(false);
    });

    test('an unreadable counter, or one already on the next day, refuses instead of starting over', async () => {
        await PRO_BUCKET.put('auth/budget/pricing.json', '{not json');
        expect(await claimMailBudget('pricing', T0)).toBe(false);
        await PRO_BUCKET.put('auth/budget/pricing.json', JSON.stringify({ day: '2026-12-07', n: 1 }));
        expect(await claimMailBudget('pricing', T0)).toBe(false);  // T0 is 2026-12-06
        expect(await counter('auth/budget/pricing.json')).toBe(1);
        expect(await claimMailBudget('pricing', T0 + 86_400_000)).toBe(true);
    });

    test('a burst of parallel claims takes no more than the budget', async () => {
        memEnv.MAIL_CAP_PRICING = '3';
        PRO_BUCKET.lag = 5;  // every read waits, so the claims overlap
        const got = await Promise.all(Array.from({ length: 12 }, () => claimMailBudget('pricing', T0)));
        expect(got.filter(Boolean).length).toBeLessThanOrEqual(3);
        expect(got.filter(Boolean).length).toBeGreaterThan(0);
    });
});

describe('verified mail and report reservations', () => {
    const key = 'auth/budget/data-report.json';
    test('a malformed day or count can neither reserve nor release a report', async () => {
        const write = vi.spyOn(PRO_BUCKET, 'put');
        for (const value of [{}, { day: '2026-02-29', n: 5 }, ...[-1, 0.5, '1', null].map(n => ({ day: '2026-12-06', n }))]) {
            await PRO_BUCKET.put(key, JSON.stringify(value));
            write.mockClear();
            expect(await claimDataReportSlot(T0)).toBe('busy');
            await releaseDataReportSlot(T0);
            expect(write).not.toHaveBeenCalled();
        }
    });

    test('a mismatched read cannot replace the current allowance', async () => {
        await PRO_BUCKET.put(key, JSON.stringify({ day: '2026-12-06', n: 5 }));
        const obj = (await PRO_BUCKET.get(key))!;
        vi.spyOn(PRO_BUCKET, 'get').mockResolvedValueOnce({ ...obj, key: 'other' });
        const write = vi.spyOn(PRO_BUCKET, 'put');
        expect(await claimDataReportSlot(T0)).toBe('busy');
        expect(write).not.toHaveBeenCalled();
    });

    test('an ambiguous debit never claims success or takes another slot', async () => {
        const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce({ key, etag: 'etag', size: 1 });
        expect(await claimDataReportSlot(T0)).toBe('busy');
        expect(put).toHaveBeenCalledOnce();
    });

    test('a cooldown for a different key cannot consume either mail budget', async () => {
        const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce({ key, etag: 'etag', size: 2 });
        expect(await claimLoginSend('local', T0)).toBe(false);
        expect(put).toHaveBeenCalledOnce();
        expect(PRO_BUCKET.m.size).toBe(0);
    });

    test('a cooldown outage refuses delivery without exposing storage details', async () => {
        vi.spyOn(PRO_BUCKET, 'put').mockRejectedValueOnce(new Error('private path'));
        const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await claimLoginSend('local', T0)).toBe(false);
        expect(JSON.stringify(log.mock.calls)).not.toContain('private path');
    });
});

describe('verifyTurnstile', () => {
    const base = { siteKey: 'k', secret: 's', token: 'tok', ip: '203.0.113.9', action: 'pro-login', hostname: 'gameonpaper.com' };
    const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
    const pass = { success: true, action: 'pro-login', hostname: 'gameonpaper.com' };

    test("'off' unless both keys are set, without asking siteverify", async () => {
        const f = reply(pass);
        expect(await verifyTurnstile({ ...base, secret: undefined, fetchImpl: f })).toBe('off');
        expect(await verifyTurnstile({ ...base, siteKey: undefined, fetchImpl: f })).toBe('off');  // no widget, so no token
        expect(f).not.toHaveBeenCalled();
    });
    test('a fresh token for this form and host passes; the secret, token and IP go to siteverify', async () => {
        const f = reply(pass);
        expect(await verifyTurnstile({ ...base, fetchImpl: f })).toBe(true);
        const body = (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as URLSearchParams;
        expect(Object.fromEntries(body)).toEqual({ secret: 's', response: 'tok', remoteip: '203.0.113.9' });
    });
    test('fails closed: no token, an oversized one, another action or host, a refusal, an error, siteverify down', async () => {
        expect(await verifyTurnstile({ ...base, token: null, fetchImpl: reply(pass) })).toBe(false);
        expect(await verifyTurnstile({ ...base, token: 'x'.repeat(2049), fetchImpl: reply(pass) })).toBe(false);
        expect(await verifyTurnstile({ ...base, fetchImpl: reply({ ...pass, action: 'pricing-request' }) })).toBe(false);
        expect(await verifyTurnstile({ ...base, fetchImpl: reply({ ...pass, hostname: 'evil.example' }) })).toBe(false);
        expect(await verifyTurnstile({ ...base, fetchImpl: reply({ success: false, 'error-codes': ['timeout-or-duplicate'] }) })).toBe(false);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await verifyTurnstile({ ...base, fetchImpl: reply(pass, 500) })).toBe(false);
        expect(await verifyTurnstile({ ...base, fetchImpl: vi.fn(async () => { throw new Error('down'); }) })).toBe(false);
        // an outage is logged; a token that merely fails is not
        expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(['[turnstile] siteverify answered 500', '[turnstile] siteverify unreachable: Error: down']);
    });
});

describe('the forms', () => {
    const post = (path: string, body: string) => new Request(`https://gameonpaper.com${path}`, {
        method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.9' },
    });
    const render = async (page: 'pricing' | 'pro/login', request: Request) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToResponse(page === 'pricing' ? PricingPage : LoginPage, { request, locals: { preview: true } as any });
    };
    /** siteverify passes for `action`; Resend takes every mail, returned as { to, subject } */
    const siteverify = (action: string) => {
        const mail: { to: string[]; subject: string }[] = [];
        memEnv.RESEND_API_KEY = 're_test';
        vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
            if (String(u).includes('challenges.cloudflare.com')) {
                return new Response(JSON.stringify({ success: true, action, hostname: 'gameonpaper.com' }));
            }
            if (String(u) === 'https://api.resend.com/emails') {
                mail.push(JSON.parse(String(init?.body)));
                return new Response('{"id":"m1"}');
            }
            throw new Error(`unexpected fetch ${u}`);
        }));
        return mail;
    };
    const keys = () => [...PRO_BUCKET.m.keys()];
    const request = 'product=Agency&email=coach%40example.edu&name=C';

    test('on, with Checkout open: the two checkout forms and the request form each get a widget, api.js loads once', async () => {
        Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'sec', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
        const html = await (await render('pricing', new Request('https://gameonpaper.com/pricing'))).text();
        expect(html.match(/data-action="checkout"/g)).toHaveLength(2);
        expect(html.match(/data-action="pricing-request"/g)).toHaveLength(1);
        expect(html.match(/class="cf-turnstile mb-2"[^>]*min-height: 70px/g)).toHaveLength(3);
        expect(html.match(/turnstile\/v0\/api\.js/g)).toHaveLength(1);
    }, 60_000);

    test('off (no keys): no widget, and the pricing request sends as before within its budget', async () => {
        secrets.PRO_CONTACT_EMAIL = 'owner@example.com';
        const html = await (await render('pricing', post('/pricing', request))).text();
        expect(html).not.toContain('cf-turnstile');
        expect(html).toContain('id="pricing-sent"');
        expect(keys()).toEqual(['auth/budget/pricing.json']);
    }, 60_000);

    test('on: the widget renders; a pricing request without a token is refused before any budget or mail', async () => {
        Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'sec', PRO_CONTACT_EMAIL: 'owner@example.com' });
        const html = await (await render('pricing', post('/pricing', request))).text();
        expect(html).toContain('data-sitekey="site"');
        expect(html).toContain('data-action="pricing-request"');
        expect(html).toContain('did not pass');
        expect(keys()).toEqual([]);
        const mail = siteverify('pricing-request');
        const ok = await (await render('pricing', post('/pricing', `${request}&cf-turnstile-response=tok`))).text();
        expect(ok).toContain('id="pricing-sent"');
        expect(keys()).toEqual(['auth/budget/pricing.json']);
        expect(mail.map((m) => [m.to, m.subject])).toEqual([[['owner@example.com'], 'Pro invoice request: Agency']]);
    }, 60_000);

    test('only the secret set: no widget, and the forms work as with Turnstile off', async () => {
        Object.assign(secrets, { TURNSTILE_SECRET_KEY: 'sec', PRO_CONTACT_EMAIL: 'owner@example.com' });
        const html = await (await render('pricing', post('/pricing', request))).text();
        expect(html).not.toContain('cf-turnstile');
        expect(html).toContain('id="pricing-sent"');
    }, 60_000);

    test('a subscriber and a stranger get the same page', async () => {
        await SESSION.put('pro:ent:coach@example.edu', JSON.stringify({ tier: 'pro', expires: '2099-01-01T00:00:00Z' }));
        const body = async (email: string) => (await (await render('pro/login', post('/pro/login', `email=${encodeURIComponent(email)}`))).text())
            .replace(/<script[\s\S]*?<\/script>/g, '');
        expect(await body('coach@example.edu')).toBe(await body('nobody@example.edu'));
        expect(await budgetUsed()).toBe(1);
        // R2 down: the subscriber's page is still the stranger's
        const put = vi.spyOn(PRO_BUCKET, 'put').mockRejectedValue(new Error('R2 down'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        PRO_BUCKET.m.clear();
        expect(await body('coach@example.edu')).toBe(await body('nobody@example.edu'));
        put.mockRestore();
    }, 60_000);

    test('on: a sign-in post without a token is refused before the address is looked up or mailed', async () => {
        Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'sec' });
        await SESSION.put('pro:ent:coach@example.edu', JSON.stringify({ tier: 'pro', expires: '2099-01-01T00:00:00Z' }));
        const lookup = vi.spyOn(SESSION, 'get');
        const html = await (await render('pro/login', post('/pro/login', 'email=coach%40example.edu'))).text();
        expect(html).toContain('data-action="pro-login"');
        expect(html).toContain('did not pass');
        expect(keys()).toEqual([]);
        expect(lookup.mock.calls.filter(([k]) => String(k).startsWith('pro:ent:'))).toEqual([]);  // never looked up
        const mail = siteverify('pro-login');
        await render('pro/login', post('/pro/login', 'email=coach%40example.edu&cf-turnstile-response=tok'));
        expect(await budgetUsed()).toBe(1);  // past the check, the link went out
        expect(mail.map((m) => m.to)).toEqual([['coach@example.edu']]);
    }, 60_000);
});
