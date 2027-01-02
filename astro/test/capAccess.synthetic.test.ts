import { afterEach, expect, test, vi } from 'vitest';
import { CAP_RELEASE_URL, inspectCapFile, resetCapMemo } from '../src/resources/nbaCap';

const auth = vi.hoisted(() => ({ token: '' }));
vi.mock('astro:env/server', () => ({ getSecret: (name: string) => name === 'NBA_CAP_DATA_TOKEN' ? auth.token : undefined }));

afterEach(() => {
    auth.token = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetCapMemo();
});

test('preview access can be removed without waiting for a failed release lookup to expire', async () => {
    const fetcher = vi.fn(async () => new Response('private upstream error', { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    auth.token = 'synthetic-reader';
    const read = await inspectCapFile();
    expect(read).toEqual({ ok: false, reason: 'unavailable', failure: 'release-denied' });
    auth.token = '';
    expect(await inspectCapFile()).toEqual({ ok: false, reason: 'unconfigured' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(logs.mock.calls).toEqual([['[nba-cap] release-denied']]);
});

test('parallel preview readers share one download and no credential follows the storage redirect', async () => {
    const asset = 'https://api.github.com/repos/sportsdataverse/nba-cap-data/releases/assets/42';
    const location = 'https://release-assets.githubusercontent.com/synthetic';
    auth.token = 'synthetic-reader';
    const fetcher = vi.fn(async (url: string, _init: RequestInit) => {
        if (url === CAP_RELEASE_URL) return Response.json({
            tag_name: 'nba_cap_sheets', draft: false,
            assets: [{ name: 'gop_team_cap.json', url: asset, state: 'uploaded', size: 2 }],
        });
        if (url === asset) return new Response(null, { status: 302, headers: { location } });
        return new Response('{}');
    });
    vi.stubGlobal('fetch', fetcher);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const results = await Promise.all(Array.from({ length: 8 }, () => inspectCapFile()));
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([CAP_RELEASE_URL, asset, location]);
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init.headers).get('authorization')))
        .toEqual(['Bearer synthetic-reader', 'Bearer synthetic-reader', null]);
    expect(fetcher.mock.calls.map(([, init]) => init.redirect)).toEqual(['error', 'manual', 'error']);
    for (const result of results) expect(result).toMatchObject({ ok: false, failure: 'invalid-file' });
});
