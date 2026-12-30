import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import { CONTRACT_MAX, entitlementParts, seatContract } from '../src/utils/entitlements';
import { seatNote, seatsOf } from '../src/utils/seatRecord';
import { POST as saveSeat } from '../src/pages/admin/api/pro-entitlement';
import { GET } from '../src/pages/pro/file/[...key]';
import { POST } from '../src/pages/pro/board';
import { runProDigest } from '../src/resources/pro';
import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
afterEach(() => {
    vi.restoreAllMocks();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    delete memEnv.PRO_DIGEST_ENABLED;
});

test('five competing claims release the opened file and preserve the other writer’s counter', async () => {
    const key = 'pro/2026/players/1.pdf';
    const cancel = vi.fn();
    const get = vi.spyOn(PRO_BUCKET, 'get').mockResolvedValueOnce({ key, size: 12, body: new ReadableStream({ cancel }) } as any);
    const save = PRO_BUCKET.put.bind(PRO_BUCKET);
    const put = vi.spyOn(PRO_BUCKET, 'put').mockImplementation(async (path, value, options) => {
        const attempted = JSON.parse(value);
        // A competing CSV takes this slot before each conditional PDF write.
        await save(path, JSON.stringify({ ...attempted, pdf: 0 }));
        return save(path, value, options);
    });
    const pro = { tier: 'analyst', email: 'test@example.org' };
    const response = await GET({ params: { key }, locals: { pro } } as any);
    expect(response.status).toBe(429);
    expect(response.headers.has('Content-Disposition')).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledTimes(6);
    expect(put).toHaveBeenCalledTimes(5);
    expect(JSON.parse([...PRO_BUCKET.m.values()][0].v)).toMatchObject({ n: 5, pdf: 0 });
});

test('seat names fit the audit field without losing words to padding or splitting a symbol', async () => {
    const email = 'seat@example.org', symbol = '\u{1f3c8}';
    for (const [team, expected] of [['A' + ' '.repeat(100) + 'B', 'A B'], ['a'.repeat(99) + symbol, 'a'.repeat(99)], ['x'.repeat(98) + symbol, 'x'.repeat(98) + symbol]]) {
        const request = new Request('https://gameonpaper.com/admin/api/pro-entitlement', {
            method: 'POST', body: new URLSearchParams({ email, tier: 'agency', team, expires: '2099-01-01', action: 'save' }),
        });
        expect((await saveSeat({ request, locals: { adminAuthed: true } } as any)).status).toBe(303);
        const raw = await SESSION.get('pro:ent:' + email, 'json');
        expect(raw.team).toBe(expected);
        expect(seatsOf([{ email, raw }])[0].team).toBe(expected);
    }
});

test('an impossible save returns the form error and leaves the existing grant intact', async () => {
    const email = 'seat@example.org', key = 'pro:ent:' + email;
    const prior = { tier: 'program', expires: '2099-01-01', team: 'State' };
    await SESSION.put(key, JSON.stringify(prior));
    const request = new Request('https://gameonpaper.com/admin/api/pro-entitlement', {
        method: 'POST', body: new URLSearchParams({ email, tier: 'agency', expires: '2099-02-29', action: 'save' }),
    });
    const response = await saveSeat({ request, locals: { adminAuthed: true } } as any);
    expect(response.status).toBe(303);
    expect(decodeURIComponent(response.headers.get('Location')!)).toContain('error: tier and an expiry date are required');
    expect(await SESSION.get(key, 'json')).toEqual(prior);
});

test('the seat roster does not label a normalized invalid day as a known expiry', () => {
    const seats = seatsOf([{ email: 'seat@example.org', raw: { tier: 'program', expires: '2025-02-29' } }]);
    expect(seats[0]).toMatchObject({ live: false, expires: null });
    expect(seatNote(seats)).toContain('1 with unknown end date');
});

test('the seat form, active reader and archived roster preserve whole characters at the contract limit', async () => {
    const prefix = 'x'.repeat(CONTRACT_MAX - 1);
    const symbol = '\u{1f3c8}';
    const raw = { tier: 'program', expires: '2099-01-01', contract: prefix + symbol };
    const email = 'test@example.org';
    const request = new Request('https://gameonpaper.com/admin/api/pro-entitlement', {
        method: 'POST', body: new URLSearchParams({ ...raw, email, action: 'save' }),
    });
    const response = await saveSeat({ request, locals: { adminAuthed: true } } as any);
    expect(response.status).toBe(303);
    expect((await SESSION.get('pro:ent:' + email, 'json')).contract).toBe(prefix);
    expect(entitlementParts(raw).pro?.contract).toBe(prefix);
    expect(seatsOf([{ email, raw: { ...raw, expires: '2020-01-01' } }])[0]).toMatchObject({ contract: prefix, live: false });
    const fits = prefix.slice(1) + symbol;
    expect(seatContract('program', fits)).toBe(fits);
});

test('repair a retired filter and stop using the actual portal buttons and hidden fields', async () => {
    memEnv.PRO_DIGEST_ENABLED = '1';
    const pro = { email: 'test@example.org', tier: 'pro', expires: '2099-01-01', addons: ['portal'] };
    await SESSION.put('pro:ent:' + pro.email, JSON.stringify(pro));
    await SESSION.put('pro:filters:' + pro.email, JSON.stringify({ metric: 'retired', min: 80 }));
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import('../src/pages/pro/portal.astro');
    const url = 'https://gameonpaper.com/pro/portal?pos=WR&metric=rec_EPAplay&min=0';
    const submit = async (action: string, wording: string) => {
        const html = await container.renderToString(Page, { locals: { pro, preview: true } as any, request: new Request(url) });
        const { window } = new JSDOM(html, { url });
        try {
            const form = window.document.querySelector<HTMLFormElement>('#pro-digest-filters')!;
            expect(form.textContent).toContain(wording);
            const button = form.querySelector<HTMLButtonElement>('button[value="' + action + '"]')!;
            const body = new URLSearchParams();
            new window.FormData(form, button).forEach((value, key) => body.append(key, String(value)));
            const request = new Request(form.action, { method: form.method, body });
            expect((await POST({ request, locals: { pro } } as any)).status).toBe(303);
        } finally { window.close(); }
    };
    const sent: string[] = [];
    const run = () => runProDigest('2026-12-02', '2026-12-03', 'https://gameonpaper.com', async mail => {
        sent.push(mail.to);
        return true;
    });
    expect(await run()).toBe(0);
    await submit('filters', 'paused because your saved filters are no longer valid');
    expect(await SESSION.get('pro:filters:' + pro.email, 'json')).toEqual({ pos: 'WR', metric: 'rec_EPAplay', min: 0 });
    expect(await run()).toBe(1);
    await submit('clear-filters', 'band 0+');
    expect(await run()).toBe(0);
    expect(sent).toEqual([pro.email]);
}, 60_000);
