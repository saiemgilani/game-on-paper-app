/**
 * What /pricing says a plan costs is what Checkout charges: the page is drawn with Checkout open, and each of its
 * Subscribe buttons is posted to /billing/checkout against a fake Stripe. Nothing reaches a network.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test_only' } as Record<string, string>)[k],
}));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { renderLocals } from './helpers/renderLocals';
import { STRIPE_PRICES, type StripePrice } from './helpers/stripePrices';
import { POST as checkout } from '../src/pages/billing/checkout';
import { TERMS_VERSION } from '../src/utils/legalPages';

let edit: Partial<StripePrice> = {};
let sold: URLSearchParams[] = [];
beforeEach(() => {
    edit = {};
    sold = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(String(url));
        if (u.pathname === '/v1/prices') {
            const price = STRIPE_PRICES[u.searchParams.get('lookup_keys[]') ?? ''];
            return Response.json({ data: price ? [{ ...price, ...edit }] : [] });
        }
        if (u.pathname === '/v1/checkout/sessions') {
            sold.push(new URLSearchParams(String(init.body)));
            return Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
        }
        throw new Error(`unexpected fetch: ${u}`);
    }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const buy = async (plan: string) => (await checkout({
    request: new Request('https://gameonpaper.com/billing/checkout', {
        method: 'POST', body: new URLSearchParams({ plan, terms: TERMS_VERSION, email: 'a@example.com' }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://gameonpaper.com' },
    }),
    locals: { preview: true },
} as any)).headers.get('location');

/** The plan each Subscribe button sells, with the price printed in its cell. */
let shown: Record<string, string> = {};
let text = '';
beforeAll(async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    const { default: Page } = await import('../src/pages/pricing.astro');
    const html = await container.renderToString(Page, {
        request: new Request('https://gameonpaper.com/pricing'), locals: renderLocals({ preview: true }),
    });
    const doc = new JSDOM(html).window.document;
    shown = Object.fromEntries([...doc.querySelectorAll<HTMLButtonElement>('button[name=plan]')]
        .map((b) => [b.value, b.closest('td')!.querySelector('.numeral')!.textContent!.trim()]));
    text = doc.querySelector('#plus')!.textContent!.replace(/\s+/g, ' ');
}, 30_000);

describe('the price shown is the price charged', () => {
    test('every plan on the page is sold at the amount, currency and interval printed beside its button', async () => {
        expect(Object.keys(shown).sort()).toEqual(Object.keys(STRIPE_PRICES).sort());
        for (const [plan, price] of Object.entries(shown)) {
            expect(await buy(plan), plan).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
            const id = sold.at(-1)!.get('line_items[0][price]');
            const charged = Object.values(STRIPE_PRICES).find((p) => p.id === id)!;
            expect(charged.currency).toBe('usd');
            const [, dollars, per] = price.match(/^\$([\d,]+)\/(mo|yr)$/)!;
            expect([Number(dollars.replace(',', '')) * 100, per], plan)
                .toEqual([charged.unit_amount, charged.recurring.interval === 'year' ? 'yr' : 'mo']);
            expect(sold.at(-1)!.get('line_items[0][quantity]')).toBe('1');
        }
    });

    test('the sentence above the Plus button names the same two amounts', () => {
        expect(text).toContain(`${shown.gop_plus_monthly.replace('/mo', '')} a month or ${shown.gop_plus_annual.replace('/yr', '')} a year`);
    });

    test.each<[string, Partial<StripePrice>]>([
        ['another amount', { unit_amount: 700 }],
        ['another currency', { currency: 'eur' }],
        ['weekly billing', { recurring: { interval: 'week', interval_count: 1 } }],
        ['every three periods', { recurring: { interval: 'month', interval_count: 3 } }],
        ['a tiered price', { unit_amount: null }],
    ])('a Stripe price with %s is not sold', async (_, change) => {
        edit = change;
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const plan of Object.keys(STRIPE_PRICES))
            expect(await buy(plan), plan).toBe(`/pricing?billing=unavailable#${plan.startsWith('gop_plus') ? 'plus' : 'pricing-card'}`);
        expect(sold).toEqual([]);
        expect(log).toHaveBeenCalledTimes(Object.keys(STRIPE_PRICES).length);
    });
});
