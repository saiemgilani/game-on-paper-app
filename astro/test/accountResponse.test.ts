import { afterEach, expect, test, vi } from 'vitest';
import { SESSION } from './helpers/memKV';
import { defaultCard, exportAccount, fillSubscriptionViews, listInvoices } from '../src/resources/account';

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

test('a deleted expanded customer cannot supply invoices or a saved method', async () => {
    const customer = { id: 'cus_a', deleted: true };
    billing.stripe.mockResolvedValueOnce({ data: [{ ...invoice, customer }], has_more: false });
    await expect(listInvoices('cus_a')).rejects.toThrow('customer');
    billing.stripe.mockResolvedValueOnce({ data: [{ customer, default_payment_method: { type: 'link' } }] });
    await expect(defaultCard('cus_a')).rejects.toThrow('customer');
});

test('an oversized page cannot overrun the invoice export budget', async () => {
    const data = Array.from({ length: 11 }, (_, i) => ({ ...invoice, id: 'in_' + i }));
    billing.stripe.mockResolvedValueOnce({ data, has_more: false });
    await expect(listInvoices('cus_a')).rejects.toThrow('Oversized');
    billing.stripe.mockResolvedValueOnce({ data: data.slice(0, 10), has_more: false });
    expect((await listInvoices('cus_a')).rows).toHaveLength(10);
});

test('overlapping invoice pages preserve verified history and report missing coverage, including drafts', async () => {
    const owner = 'local@example.invalid';
    await SESSION.put('pro:cust:' + owner, 'cus_a');
    for (const status of ['draft', 'paid']) {
        const first = { ...invoice, status };
        billing.stripe.mockResolvedValueOnce({ data: [first, { ...invoice, id: 'in_2' }], has_more: true })
            .mockResolvedValueOnce({ data: [first, { ...invoice, id: 'in_3' }], has_more: false });
        const result = await exportAccount(owner);
        expect(result).toMatchObject({ complete: false, invoices_complete: false });
        expect((result.invoices as { id: string }[]).map(row => row.id)).toEqual(status === 'draft' ? ['in_2'] : ['in_1', 'in_2']);
    }
});

test('a damaged customer key cannot report empty, complete billing history', async () => {
    const owner = 'local@example.invalid';
    for (const key of ['', '  ']) {
        await SESSION.put('pro:cust:' + owner, key);
        expect(await exportAccount(owner)).toMatchObject({ complete: false, invoices_complete: false });
    }
    expect(billing.stripe).not.toHaveBeenCalled();
});

test('an invalid saved-card list is an outage, only a real empty list means no card', async () => {
    const fallback = (data: unknown) => {
        billing.stripe.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ id: 'cus_a' }).mockResolvedValueOnce({ data });
        return defaultCard('cus_a');
    };
    for (const invalid of [null, {}, [null], [{}, {}]]) await expect(fallback(invalid)).rejects.toThrow('saved payment');
    expect(await fallback([])).toBeNull();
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
