import { readFileSync } from 'node:fs';
import type { APIContext } from 'astro';
import { beforeEach, expect, test, vi } from 'vitest';
import { accessSources, sourceRows } from '../src/admin/accessSources';
import { GET } from '../src/pages/admin/api/access-sources';

const { head, read } = vi.hoisted(() => ({ head: vi.fn(), read: vi.fn() }));
vi.mock('cloudflare:workers', () => ({ env: { PRO_BUCKET: { head } } }));
vi.mock('../src/resources/nbaCap', () => ({ readCapFile: read }));
vi.mock('../src/resources/pro', () => ({ PRO_MBB_SEASON: 2027 }));

const owner = { adminAuthed: true, adminUser: { user: 'test', role: 'owner' }, flagOverrides: { 'admin-access': true } };
function check(locals: object, method = 'GET') {
    const request = new Request('https://gameonpaper.com/admin/api/access-sources?path=private', { method });
    return GET({ request, locals } as APIContext);
}
beforeEach(() => {
    head.mockReset().mockResolvedValue(null);
    read.mockReset().mockResolvedValue({ ok: false, reason: 'unconfigured' });
});

test('only a preview owner can inspect stores, and only with GET', async () => {
    for (const locals of [{}, { ...owner, adminAuthed: false }, { ...owner, adminUser: undefined },
        { ...owner, adminUser: { role: 'service' } },
        { ...owner, flagOverrides: { 'admin-access': false } }, { ...owner, adminUser: { role: 'reviewer' } }]) {
        expect((await check(locals)).status).toBe(404);
    }
    expect((await check(owner, 'HEAD')).status).toBe(405);
    expect(head).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
});

test('only fixed metadata is read, including the previous release used by the MBB fallback', async () => {
    head.mockImplementation(async (key: string) => {
        if (key.includes('rosters')) throw new Error('private error');
        if (key.includes('2027')) return { size: 0 };
        return key.includes('2026') ? { size: 120, etag: 'private' } : null;
    });
    const response = await check(owner);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ netsCap: 'unconfigured', odds: 'absent', mbb: { season: 2027,
        player: { current: 'empty', previous: 'present' }, roster: { current: 'unavailable', previous: 'unavailable' } } });
    expect(head.mock.calls.map(([key]) => key).sort()).toEqual([
        'pro/mbb/2026/players/5044426.json', 'pro/mbb/2026/rosters/97.json',
        'pro/mbb/2027/players/5044426.json', 'pro/mbb/2027/rosters/97.json', 'pro/odds/odds.json',
    ]);
});

test('reports only cap readability, including when the renderer would refuse private fields', async () => {
    const file = JSON.parse(readFileSync(new URL('./fixtures/nba-team-cap.json', import.meta.url), 'utf8'));
    read.mockResolvedValueOnce({ ok: true, file });
    expect(await (await check(owner)).json()).toMatchObject({ netsCap: 'present' });
    read.mockResolvedValueOnce({ ok: true, file: { ...file, admin_only_fields: ['unrecognized'] } });
    expect(await (await check(owner)).json()).toMatchObject({ netsCap: 'unsupported' });
});

test('source rows keep the two MBB years distinct and never display exception details or object keys', async () => {
    head.mockImplementation(async (key: string) => {
        if (key.includes('rosters')) throw new Error('private error');
        if (key.includes('2027')) return { size: 0 };
        return key.includes('2026') ? { size: 120, etag: 'private' } : null;
    });
    expect(sourceRows(await accessSources())).toEqual([
        { name: 'Brooklyn cap sheet', status: 'Not configured' },
        { name: 'Odds report', status: 'Missing' },
        { name: 'MBB player · 2027', status: 'Empty' },
        { name: 'MBB player · 2026', status: 'Present' },
        { name: 'MBB roster · 2027', status: 'Read failed' },
        { name: 'MBB roster · 2026', status: 'Read failed' },
    ]);
});

test('a stalled object check preserves the results of the other probes', async () => {
    vi.useFakeTimers();
    try {
        head.mockImplementation((key: string) => key.includes('odds') ? new Promise(() => {}) : Promise.resolve({ size: 42 }));
        const checking = accessSources();
        await vi.advanceTimersByTimeAsync(3000);
        expect(await checking).toMatchObject({
            odds: 'unavailable', mbb: { player: { current: 'present' }, roster: { previous: 'present' } },
        });
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});
