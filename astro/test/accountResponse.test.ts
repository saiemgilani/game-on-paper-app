import { afterEach, expect, test, vi } from 'vitest';
import { SESSION } from './helpers/memKV';
import { defaultCard, fillSubscriptionViews, listInvoices } from '../src/resources/account';

const billing = vi.hoisted(() => ({ stripe: vi.fn(), getSubscription: vi.fn() }));
vi.mock('../src/resources/billing', async orig => ({ ...(await orig<object>()), ...billing }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    SESSION.m.clear();
    vi.restoreAllMocks();
    vi.resetAllMocks();
});

test('subscription recovery matches each request and never logs upstream detail', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const owner = 'local@example.invalid';
    const metadata = { gop_email: owner };
    billing.getSubscription.mockResolvedValueOnce({ id: 'sub_unrequested', metadata })
        .mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce({ id: 'sub_ok', metadata, status: 'active' });
    const views = await fillSubscriptionViews(owner, {}, ['sub_a', 'sub_b', 'sub_ok']);
    expect(Object.keys(views)).toEqual(['sub_ok']);
    expect(JSON.stringify([...SESSION.m.values()])).not.toContain('sub_unrequested');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private detail');
});

const invoice = { id: 'in_1', status: 'paid', customer: 'cus_a' };
test('invoice rows must belong to the stored customer even when expanded', async () => {
    for (const customer of ['cus_b', { id: 'cus_b' }, null]) {
        billing.stripe.mockResolvedValueOnce({ data: [{ ...invoice, customer }], has_more: false });
        await expect(listInvoices('cus_a')).rejects.toThrow('customer');
    }
    billing.stripe.mockResolvedValueOnce({ data: [{ ...invoice, customer: { id: 'cus_a' } }], has_more: false });
    expect((await listInvoices('cus_a')).rows).toHaveLength(1);
});

test('partial and non-advancing pages cannot claim a complete history', async () => {
    for (const page of [{}, { data: [] }, { data: [], has_more: true }, { data: [invoice, invoice], has_more: false },
        { data: [{ ...invoice, id: 'in_last' }], has_more: true }, { data: [null], has_more: false }]) {
        billing.stripe.mockResolvedValueOnce(page);
        await expect(listInvoices('cus_a', 'in_last')).rejects.toThrow();
    }
});

test('a mismatched or deleted customer cannot supply a default or trigger a saved-card fallback', async () => {
    for (const customer of [{ id: 'cus_b' }, { id: 'cus_a', deleted: true }]) {
        billing.stripe.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce(customer);
        await expect(defaultCard('cus_a')).rejects.toThrow('customer');
    }
    expect(billing.stripe).toHaveBeenCalledTimes(4);
});

test('all three method sources check explicit customer ownership', async () => {
    const foreign = { customer: 'cus_b', type: 'link' };
    for (const replies of [[{ data: [{ customer: 'cus_b', default_payment_method: {} }] }],
        [{ data: [{ customer: 'cus_a', default_payment_method: foreign }] }],
        [{ data: [] }, { id: 'cus_a', invoice_settings: { default_payment_method: foreign } }],
        [{ data: [] }, { id: 'cus_a' }, { data: [foreign] }]]) {
        for (const reply of replies) billing.stripe.mockResolvedValueOnce(reply);
        await expect(defaultCard('cus_a')).rejects.toThrow('customer');
    }
});
