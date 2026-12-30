import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import { monthlyBudget } from '../src/resources/seasonMonthlyBudget';
import { seatsOf } from '../src/utils/seatRecord';
import { seatsNote } from '../src/utils/adminCustomersTab';
import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    delete memEnv.PRO_DIGEST_ENABLED;
});

test.each(['deadline', 'month'])('a budget reread crossing the %s cannot write again', async boundary => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date(boundary === 'month' ? '2026-12-31T23:59:59Z' : '2026-12-03T12:00:00Z');
    vi.setSystemTime(start);
    const path = 'quota/season-budget/current.json';
    const stored = JSON.stringify({ month: '2026-12', calls: 5, microUsd: 120 });
    await PRO_BUCKET.put(path, stored);
    const get = PRO_BUCKET.get.bind(PRO_BUCKET);
    const reads = vi.spyOn(PRO_BUCKET, 'get').mockImplementationOnce(get).mockImplementationOnce(async key => {
        const result = await get(key);
        vi.setSystemTime(start.getTime() + 1000);
        return result;
    });
    const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce(null);
    const budget = await monthlyBudget(PRO_BUCKET as unknown as R2Bucket, start);
    expect(await budget.reserve(0.02, 50, start.getTime() + (boundary === 'month' ? 5000 : 1000))).toBe(false);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledOnce();
    expect(PRO_BUCKET.m.get(path)!.v).toBe(stored);
});

test('an active contract conflict cannot suppress either roster coverage warning', () => {
    const seats = seatsOf(['A', 'B'].map(team => ({ email: team + '@example.org',
        raw: { tier: 'program', contract: 'State', team, expires: '2099-01-01' } })));
    const summary = seatsNote({ seats, capped: true, seatsUnread: 2 });
    expect(summary).toContain('different tiers or organizations under the same contract (State)');
    expect(summary).toContain('2 stored rows could not be read');
    expect(summary).toContain('The list is capped');
});

test('a dropped or ambiguous query cannot silently broaden a saved email filter', async () => {
    memEnv.PRO_DIGEST_ENABLED = '1';
    const pro = { email: 'test@example.org', tier: 'pro', expires: '2099-01-01', addons: ['portal'] };
    await SESSION.put('pro:filters:' + pro.email, JSON.stringify({ pos: 'WR' }));
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import('../src/pages/pro/portal.astro');
    const controls = async (query: string) => {
        const request = new Request('https://gameonpaper.com/pro/portal?' + query);
        const html = await container.renderToString(Page, { locals: { pro, preview: true } as any, request });
        const { window } = new JSDOM(html);
        try {
            const doc = window.document;
            return {
                save: !!doc.querySelector('#pro-digest-filters button[value="filters"]'),
                stop: !!doc.querySelector('#pro-digest-filters button[value="clear-filters"]'),
                guidance: !!doc.getElementById('pro-digest-reapply'),
            };
        } finally { window.close(); }
    };
    for (const query of ['metric=retired&min=50', 'pos=WR&pos=QB', 'min=25', 'pos=!bad', 'metric=rec_EPAplay&min=101']) {
        expect(await controls(query), query).toEqual({ save: false, stop: true, guidance: true });
    }
    for (const query of ['pos=&metric=&min=', 'pos=WR&metric=rec_EPAplay&min=0&sort=name']) {
        expect(await controls(query), query).toEqual({ save: true, stop: true, guidance: false });
    }
    expect(await SESSION.get('pro:filters:' + pro.email, 'json')).toEqual({ pos: 'WR' });
}, 60_000);
