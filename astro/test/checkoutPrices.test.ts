/**
 * What /pricing shows against what Checkout would charge (ACC-2026-0177): every Subscribe button's amount, currency and
 * billing interval, and the sentence above it, against the Stripe price its plan key sells. Offline: the prices are
 * test/fixtures/stripe-prices.json, typed from the owner's price decisions, and Stripe is a fake that answers
 * GET /v1/prices from it the way Stripe does (by lookup key, active only).
 *
 * It holds the page, the plan keys and the decided prices together. It cannot see Stripe: an amount changed in the
 * dashboard alone passes here.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, SESSION as kv } from './helpers/memKV';
import { POST as checkout } from '../src/pages/billing/checkout';
import { planByKey } from '../src/utils/billing';
import { TERMS_VERSION } from '../src/utils/legalPages';

interface Price { id: string; lookup_key: string | null; active: boolean; currency: string; unit_amount: number; type: string; recurring: { interval: string; interval_count: number } }
const PRICES: Price[] = JSON.parse(readFileSync(new URL('./fixtures/stripe-prices.json', import.meta.url), 'utf8')).data;

let prices: Price[] = [];
let sessions: URLSearchParams[] = [];
beforeEach(() => {
    kv.m.clear();
    prices = structuredClone(PRICES);
    sessions = [];
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test_only' });
    memEnv.RESEND_API_KEY = 're_test';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(String(url));
        if (u.origin !== 'https://api.stripe.com') throw new Error(`unexpected fetch: ${u}`);
        if (u.pathname === '/v1/prices') {
            const q = u.searchParams;
            return Response.json({ object: 'list', has_more: false, data: prices
                .filter((p) => p.lookup_key === q.get('lookup_keys[]') && (q.get('active') === null || String(p.active) === q.get('active')))
                .slice(0, Number(q.get('limit') ?? 10)) });
        }
        if (u.pathname === '/v1/checkout/sessions') {
            sessions.push(new URLSearchParams(String(init.body)));
            return Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
        }
        throw new Error(`unexpected fetch: ${u}`);
    }));
});
afterEach(() => { vi.unstubAllGlobals(); for (const k of Object.keys(secrets)) delete secrets[k]; });

interface Offer { plan: string; cents: number; currency: string; interval: string }
/** "$1,499/yr" as Stripe writes it: cents, currency, interval. */
function parse(text: string): Omit<Offer, 'plan'> {
    const m = text.match(/^\$([\d,]+)(\.\d{2})?\/(mo|yr)$/);
    if (!m) throw new Error(`not a price: ${JSON.stringify(text)}`);
    return { cents: Math.round(Number(m[1].replaceAll(',', '') + (m[2] ?? '')) * 100), currency: 'usd', interval: m[3] === 'mo' ? 'month' : 'year' };
}

async function pricing(): Promise<string> {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import('../src/pages/pricing.astro');
    return container.renderToString(Page, { request: new Request('https://gameonpaper.com/pricing'), locals: { preview: true } as any });
}
/** Every cell that sells something: the price it shows and the plan its button posts. */
const offers = (html: string): Offer[] => html.split('<td').filter((c) => /name="plan"/.test(c)).map((c) => ({
    plan: c.match(/<button[^>]*\bvalue="([^"]+)"/)![1],
    ...parse(c.match(/<span class="numeral"[^>]*>([^<]*)</)![1].trim()),
}));

/** Post `plan` to Checkout as its button does; the price the session would charge. */
async function charged(plan: string): Promise<Offer> {
    const r = await checkout({
        request: new Request('https://gameonpaper.com/billing/checkout', {
            method: 'POST', body: new URLSearchParams({ plan, terms: TERMS_VERSION, email: 'a@example.com' }).toString(),
            headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://gameonpaper.com' },
        }),
        locals: { preview: true },
    } as any);
    expect([r.status, r.headers.get('location')], plan).toEqual([303, 'https://checkout.stripe.com/c/pay/cs_test_1']);
    const s = sessions.at(-1)!;
    expect([s.get('mode'), s.get('line_items[0][quantity]'), s.has('line_items[1][price]')], plan).toEqual(['subscription', '1', false]);
    const p = prices.find((x) => x.id === s.get('line_items[0][price]'))!;
    expect([p.type, p.recurring.interval_count], plan).toEqual(['recurring', 1]);
    return { plan, cents: p.unit_amount, currency: p.currency, interval: p.recurring.interval };
}

test('each plan sold on /pricing is charged the amount, in the currency and at the interval the page shows', async () => {
    const shown = offers(await pricing());
    // every self-serve plan is on the page once, and nothing else is for sale
    expect(shown.map((o) => o.plan).sort()).toEqual(PRICES.filter((p) => p.active).map((p) => p.lookup_key).sort());
    expect(shown).toHaveLength(6);
    for (const o of shown) {
        expect(await charged(o.plan), o.plan).toEqual(o);
        expect(planByKey(o.plan)!.interval, o.plan).toBe(o.interval === 'month' ? 'monthly' : 'annual');
    }
    // no code, trial or other currency changes what a session charges
    for (const s of sessions) expect([...s.keys()].filter((k) => /discount|promotion|trial|currency|unit_amount|shipping/.test(k))).toEqual([]);
}, 60_000);

test('the sentence a Plus buyer agrees to names the same two prices as its buttons', async () => {
    const html = await pricing();
    const form = html.split('id="plus-checkout"')[1].split('</form>')[0];
    const [, mo, yr] = form.match(/\$([\d,.]+) a month or \$([\d,.]+) a year/)!;
    const plus = Object.fromEntries(offers(html).filter((o) => o.plan.startsWith('gop_plus_')).map((o) => [o.interval, o.cents]));
    expect({ month: Number(mo) * 100, year: Number(yr) * 100 }).toEqual(plus);
}, 60_000);

test("a retired price is never charged: Plus sells at today's price, not the archived one of the same plan", async () => {
    const old = PRICES.filter((p) => !p.active);
    expect(old.map((p) => p.unit_amount).sort()).toEqual([4000, 500].sort());
    // as if an archived price still carried the key
    for (const p of prices) if (!p.active) p.lookup_key = p.recurring.interval === 'month' ? 'gop_plus_monthly' : 'gop_plus_annual';
    prices.reverse();
    expect((await charged('gop_plus_monthly')).cents).toBe(600);
    expect((await charged('gop_plus_annual')).cents).toBe(5500);
    // and with only the archived price left, no sale
    prices = prices.filter((p) => !p.active);
    await expect(charged('gop_plus_annual')).rejects.toThrow();
    expect(sessions).toHaveLength(2);
});
