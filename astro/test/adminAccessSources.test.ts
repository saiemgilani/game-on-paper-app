import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { APIContext } from 'astro';
import { beforeEach, expect, test, vi } from 'vitest';
import { nflSample } from '../src/admin/accessPolicy';
import { InvalidPayload, SDVRequestError } from '../src/resources/sdv/response';
import { accessSources, sourceRows } from '../src/admin/accessSources';
import { withPreviewCacheGuard } from '../src/utils/responsePolicy';
import { GET } from '../src/pages/admin/api/access-sources';

const { head, read, props } = vi.hoisted(() => ({ head: vi.fn(), read: vi.fn(), props: vi.fn() }));
vi.mock('../src/resources/playerProps', () => ({ retrieveNflPlayerProps: props }));
vi.mock('cloudflare:workers', () => ({ env: { PRO_BUCKET: { head } } }));
vi.mock('../src/resources/nbaCap', () => ({ inspectCapFile: read }));
vi.mock('../src/resources/pro', () => ({ PRO_MBB_SEASON: 2027 }));

const owner = { adminAuthed: true, adminUser: { user: 'test', role: 'owner' }, flagOverrides: { 'admin-access': true } };
function check(locals: object, method = 'GET') {
    const request = new Request('https://gameonpaper.com/admin/api/access-sources?path=private', { method });
    return GET({ request, locals } as APIContext);
}
beforeEach(() => {
    props.mockReset().mockRejectedValue(new SDVRequestError(404, 'private', 'private error'));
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
    expect(props).not.toHaveBeenCalled();
});

test('a wrong report or impossible object size cannot count as a licensed source', async () => {
    for (const metadata of [{ key: 'private', size: 120 }, { size: -1 }, { size: '120' }]) {
        head.mockResolvedValue(metadata);
        const result = await accessSources();
        expect(result.odds).toBe('unavailable');
        expect(result.mbb.player.current).toBe('unavailable');
        expect(JSON.stringify(result)).not.toContain('private');
    }
});

test('only fixed samples are checked, including the previous release used by the MBB fallback', async () => {
    head.mockImplementation(async (key: string) => {
        if (key.includes('rosters')) throw new Error('private error');
        if (key.includes('2027')) return { size: 0 };
        return key.includes('2026') ? { size: 120, etag: 'private' } : null;
    });
    const response = await check(owner);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    const request = new Request('https://gameonpaper.com/admin/api/access-sources');
    const context = { request };
    const guarded = withPreviewCacheGuard(context, response);
    expect(guarded.headers.get('cache-control')).toBe('private, no-store');
    const unsafe = new Response(null, { headers: { 'Cache-Control': 'private, max-age=90' } });
    expect(withPreviewCacheGuard(context, unsafe).headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ netsCap: 'unconfigured', odds: 'absent', nflProps: 'not-found', mbb: { season: 2027,
        player: { current: 'empty', previous: 'present' }, roster: { current: 'unavailable', previous: 'unavailable' } } });
    expect(props.mock.calls).toEqual([[2026, '401873094']]);
    expect(head.mock.calls.map(([key]) => key).sort()).toEqual([
        'pro/mbb/2026/players/5044426.json', 'pro/mbb/2026/rosters/97.json',
        'pro/mbb/2027/players/5044426.json', 'pro/mbb/2027/rosters/97.json', 'pro/odds/odds.json',
    ]);
});

test('the guard adds noindex to a preview response without robots headers', () => {
    const request = new Request('https://gameonpaper.com/preview/nfl');
    const guarded = withPreviewCacheGuard({ request }, new Response(null));
    expect(guarded.headers.get('x-robots-tag')).toBe('noindex');
    expect(guarded.headers.get('cache-control')).toBe('no-store');
});

test('reports only cap readability, including when the renderer would refuse private fields', async () => {
    const file = JSON.parse(readFileSync(new URL('./fixtures/nba-team-cap.json', import.meta.url), 'utf8'));
    read.mockResolvedValueOnce({ ok: true, file });
    expect(await (await check(owner)).json()).toMatchObject({ netsCap: 'present' });
    read.mockResolvedValueOnce({ ok: true, file, stale: true });
    expect(await (await check(owner)).json()).toMatchObject({ netsCap: 'stale' });
    read.mockResolvedValueOnce({ ok: true, file: { ...file, admin_only_fields: ['unrecognized'] } });
    expect(await (await check(owner)).json()).toMatchObject({ netsCap: 'unsupported' });
});

test('owner diagnostics separate digest, reported season and Brooklyn coverage without exposing the report', async () => {
    const file = JSON.parse(readFileSync(new URL('./fixtures/nba-team-cap.json', import.meta.url), 'utf8'));
    read.mockResolvedValueOnce({ ok: true, file, digestVerified: true, stale: true, failure: 'asset-read' });
    const result = await accessSources();
    expect(result).toMatchObject({ netsCap: 'stale', capDigest: 'matched', netsSeason: 'current', capFailure: 'asset-read' });
    expect(JSON.stringify(result)).not.toMatch(/as_of_date|salary|sha256|2026-12-13|150000000/);
    expect(sourceRows(result)).toContainEqual({ name: 'Cap file · served copy', status: 'Release digest matched' });
    read.mockResolvedValueOnce({ ok: true, file: { ...file, season: 2028 }, digestVerified: false });
    expect(await accessSources()).toMatchObject({ capDigest: 'unverified', netsSeason: 'different' });
    file.teams[0].by_season = file.teams[0].by_season.slice(1);
    read.mockResolvedValueOnce({ ok: true, file, digestVerified: true });
    expect(await accessSources()).toMatchObject({ netsSeason: 'missing' });
});

test('the cap inspection distinguishes release, asset and schema failures', async () => {
    for (const [failure, check] of [['release-denied', 'denied'], ['release-limited', 'rate limit'],
        ['release-not-found', 'visibility'], ['release-read', 'release access'], ['asset-lookup', 'asset listing'],
        ['asset-read', 'asset download'], ['invalid-file', 'file format']]) {
        read.mockResolvedValueOnce({ ok: false, reason: 'unavailable', failure });
        const result = await accessSources();
        expect(result.netsCap).toBe('unavailable');
        expect(sourceRows(result).find(row => row.name === 'Cap sheet refresh')?.status).toContain(check);
    }
});

test('a readable Brooklyn sheet need not qualify for a subscriber value column', async () => {
    // The same sanitized contract fixture as the cap route. Never publish real salaries.
    const file = JSON.parse(readFileSync(new URL('./fixtures/nba-team-cap.json', import.meta.url), 'utf8'));
    for (const [privateFields, state] of [
        [[], 'eligible'], [['players.bio'], 'eligible'], [['cap_lines'], 'ineligible'],
        [['players.salary_by_season'], 'ineligible'], [['unrecognized'], undefined],
    ] as const) {
        read.mockResolvedValueOnce({ ok: true, stale: true, file: { ...file, admin_only_fields: privateFields } });
        const result = await accessSources();
        expect(result.netsCap).toBe(state ? 'stale' : 'unsupported');
        expect(result.netsValue).toBe(state);
        expect(sourceRows(result).some(r => r.name.includes('cap value'))).toBe(!!state);
        expect(JSON.stringify(result)).not.toMatch(/salary|cap_lines|unrecognized|150000000/);
    }
    expect(read).toHaveBeenCalledTimes(5);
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
        { name: 'NFL props · 401873094', status: 'Not found (404)' },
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

test('the fixed props sample matches the captured NFL game and season', () => {
    const game = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/game-401873094-nfl.json.gz', import.meta.url))).toString());
    expect(nflSample).toEqual({
        season: game.season.year, game: String(game.gameId),
        ...Object.fromEntries(game.header.competitions[0].competitors.map((t: { homeAway: string; id: string }) => [t.homeAway, Number(t.id)])),
    });
});

test('denied, invalid and failed props reads never leak details or hide the other results', async () => {
    for (const [error, state] of [
        [new SDVRequestError(401, 'secret', 'private'), 'denied'],
        [new SDVRequestError(403, 'secret', 'private'), 'denied'],
        [new InvalidPayload('secret', 'private'), 'invalid'],
        [new SDVRequestError(502, 'secret', 'private'), 'unavailable'],
        [new Error('secret'), 'unavailable'],
    ]) {
        props.mockRejectedValueOnce(error);
        const result = await (await check(owner)).json();
        expect(result).toMatchObject({ nflProps: state, odds: 'absent' });
        expect(JSON.stringify(result)).not.toMatch(/secret|private/);
    }
});

test('book counts are only a diagnostic and all sample lines must pass', async () => {
    // Same stub as the panel render test. The captured game has no published props yet.
    const row = { athlete_id: 4685720, team_id: 29, player_name: 'Bryce Young', stat: 'pass_yds', line: 215.5, n_books: 5 };
    for (const [rows, state] of [
        [[], 'empty'], [[row], 'multiple'], [[row, row], 'invalid'],
        [[row, { ...row, stat: 'pass_tds', team_id: nflSample.home === row.team_id ? nflSample.away : nflSample.home }], 'unmapped'],
        [[{ ...row, athlete_id: null }], 'unmapped'], [[{ ...row, team_id: 5 }], 'unmapped'],
        [[{ ...row, line: null }], 'invalid'], [[{ ...row, stat: 'points' }], 'invalid'],
        [[{ ...row, n_books: null }], 'unconfirmed'], [[row, { ...row, stat: 'pass_tds', n_books: 1 }], 'unconfirmed'],
    ]) {
        props.mockResolvedValueOnce(rows);
        const result = await (await check(owner)).json();
        expect(result).toMatchObject({ nflProps: state });
        expect(JSON.stringify(result)).not.toMatch(/Bryce|215|4685720/);
    }
});
