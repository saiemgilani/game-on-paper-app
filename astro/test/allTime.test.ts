import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// S17 all-time player boards: the REQUEST contract (one read, no season filter,
// qualified in its own season, top 100 by the metric), the route checks, and the
// 'all-time-leaderboards' flag -- off: 404, no header entry, no sitemap entry.
const seen: string[] = [];
const signals: (AbortSignal | undefined)[] = [];
const rushing = JSON.parse(readFileSync(new URL('./fixtures/nfl-player-consistency-2025.json', import.meta.url), 'utf8')).rushing[0];
const ok = () => Response.json({ data: [rushing] });
let respond: () => Response = ok;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        signals.push(init?.signal ?? undefined);
        return respond();
    },
}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { onRequest } from '../src/middleware';
import { PREVIEW_COOKIE } from '../src/utils/preview';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';
import { FLAGS } from '../src/utils/features';
import { ALL_TIME_CACHE, ALL_TIME_SPAN, loadAllTime, prepareAllTime } from '../src/routes/allTime';
import { isAllTimePath } from '../src/utils/players';
import { allTimePlayerQuery, retrieveAllTimePlayerSeasons, SummaryType } from '../src/resources/sdv';
import { LEAGUES } from '../src/utils/league';
import { GET as sitemap } from '../src/pages/sitemap.xml';
import Header from '../src/components/Header.astro';

beforeEach(() => { seen.length = 0; signals.length = 0; respond = ok; });

describe('the all-time read', () => {
    test('no season, qualified in its own season, order by the metric, top 100', () => {
        const q = allTimePlayerQuery('passing', 'EPAplay');
        expect(q.has('season')).toBe(false);
        expect(q.get('EPAplay_rank__gte')).toBe('1');
        expect(q.get('order')).toBe('-EPAplay');
        expect(q.get('limit')).toBe('100');
    });

    test('a counting metric has no _rank column, so it qualifies on TEPA_rank', () => {
        const q = allTimePlayerQuery('passing', 'dropbacks');
        expect(q.get('order')).toBe('-dropbacks');
        expect(q.get('TEPA_rank__gte')).toBe('1');
        expect(q.has('dropbacks_rank__gte')).toBe(false);
    });

    test('reads the league table once, per-league base', async () => {
        const rows = await retrieveAllTimePlayerSeasons({ category: SummaryType.RUSHING, metric: 'TEPA', league: 'nfl' });
        expect(rows).toEqual([rushing]);
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/nfl/rushing');
        expect(u.searchParams.has('season')).toBe(false);
        expect(u.searchParams.get('TEPA_rank__gte')).toBe('1');
    });

    test('the read carries a deadline, so a stalled API cannot hang the render', async () => {
        await retrieveAllTimePlayerSeasons({ category: SummaryType.PASSING, metric: 'EPAplay', league: 'cfb' });
        expect(signals).toHaveLength(1);
        expect(signals[0]).toBeInstanceOf(AbortSignal);
    });

    test('a failed read is null (unavailable), not an empty board', async () => {
        respond = () => new Response('boom', { status: 500 });
        expect(await retrieveAllTimePlayerSeasons({ category: SummaryType.PASSING, metric: 'TEPA', league: 'cfb' })).toBeNull();
        respond = () => new Response(JSON.stringify({ detail: 'unknown column' }), { status: 200 });
        expect(await retrieveAllTimePlayerSeasons({ category: SummaryType.RECEIVING, metric: 'TEPA', league: 'nfl' })).toBeNull();
    });

    // Nov 17 decision on #361: a rate metric needs a season's worth of plays, on top of qualifying in its season
    test('a rate metric reads the cross-season sample floor; a total or counting metric does not', () => {
        expect(allTimePlayerQuery('passing', 'EPAplay').get('dropbacks__gte')).toBe('150');
        expect(allTimePlayerQuery('passing', 'success', 'nfl').get('dropbacks__gte')).toBe('150');
        expect(allTimePlayerQuery('rushing', 'yardsplay').get('plays__gte')).toBe('75');
        expect(allTimePlayerQuery('receiving', 'catchpct').get('targets__gte')).toBe('40');
        expect(allTimePlayerQuery('receiving', 'EPAplay', 'nfl').get('targets__gte')).toBe('40');
        for (const [c, m] of [['passing', 'TEPA'], ['passing', 'dropbacks'], ['passing', 'sack_adj_yards'], ['rushing', 'yards'], ['receiving', 'targets']]) {
            expect([...allTimePlayerQuery(c, m).keys()].some((k) => /^(dropbacks|plays|targets)__/.test(k)), `${c} ${m}`).toBe(false);
        }
    });

    test('every category in both leagues has a recorded span', () => {
        for (const lg of ['cfb', 'nfl'] as const) {
            for (const c of ['passing', 'rushing', 'receiving']) expect(ALL_TIME_SPAN[lg][c], `${lg} ${c}`).toBeGreaterThan(1990);
        }
    });

    // Sourcery on #361: the NFL tables hold qualified rows from 1999, but the site's NFL
    // seasons start in 2002, so 1999-2001 rows linked to season/team pages it does not serve.
    test('no season before the league\'s first site season is read or stated', async () => {
        expect(allTimePlayerQuery('passing', 'TEPA', 'nfl').get('season__gte')).toBe(String(LEAGUES.nfl.seasons[0]));
        expect(allTimePlayerQuery('passing', 'TEPA', 'cfb').get('season__gte')).toBe(String(LEAGUES.cfb.seasons[0]));
        await retrieveAllTimePlayerSeasons({ category: SummaryType.PASSING, metric: 'TEPA', league: 'nfl' });
        expect(new URL(seen[0]).searchParams.get('season__gte')).toBe('2002');
        for (const lg of ['cfb', 'nfl'] as const) {
            for (const c of ['passing', 'rushing', 'receiving']) expect(ALL_TIME_SPAN[lg][c], `${lg} ${c}`).toBeGreaterThanOrEqual(LEAGUES[lg].seasons[0]);
        }
    });
});

describe('the all-time route', () => {
    const astro = (category: string, sort?: string) => ({
        params: { category }, locals: {} as App.Locals,
        url: new URL(`https://gameonpaper.com/all-time/players/${category}${sort ? `?sort=${sort}` : ''}`),
    }) as any;

    test('an unknown category is a 404', () => {
        expect(prepareAllTime(astro('defense'), 'cfb')).toEqual({ notFound: true });
        expect(prepareAllTime(astro('toString'), 'cfb')).toEqual({ notFound: true });
    });

    test('the NFL board hides Catch %, so its sort falls back to the default; cfb keeps it', () => {
        expect(prepareAllTime(astro('receiving', 'catchpct'), 'nfl')).toEqual({ category: 'receiving', metric: 'TEPA' });
        expect(prepareAllTime(astro('receiving', 'catchpct'), 'cfb')).toEqual({ category: 'receiving', metric: 'catchpct' });
    });

    test('the sort must be a column of the category, else the default', () => {
        expect(prepareAllTime(astro('rushing', 'yardsplay'), 'nfl')).toEqual({ category: 'rushing', metric: 'yardsplay' });
        expect(prepareAllTime(astro('rushing', 'dropbacks'), 'cfb')).toEqual({ category: 'rushing', metric: 'TEPA' });
        expect(prepareAllTime(astro('passing', 'constructor'), 'cfb')).toEqual({ category: 'passing', metric: 'TEPA' });
    });

    // A header-less 200 is held ~2 h by Workers Caching: "unavailable" must say no-store, and
    // a good board takes the season boards' policy.
    const page = (category: string) => {
        const cacheSets: unknown[] = [];
        const headers = new Headers();
        const a = {
            params: { category }, locals: {} as App.Locals, url: new URL(`https://gameonpaper.com/all-time/players/${category}`),
            cache: { set: (c: unknown) => { cacheSets.push(c); } }, response: { headers },
        } as any;
        return { a, cacheSets, headers };
    };

    test('a failed read is never cached', async () => {
        respond = () => new Response('boom', { status: 500 });
        const { a, cacheSets, headers } = page('passing');
        const r = await loadAllTime(a, 'cfb');
        expect('rows' in r && r.rows).toBeNull();
        expect(cacheSets).toEqual([false]);
        expect(headers.get('Cache-Control')).toBe('no-store');
    });

    test('a partial or repeated player-season response cannot be cached as a complete board', async () => {
        const { nfl_passing: data } = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url), 'utf8'));
        // The same QB appears for two different seasons in these rows.
        for (const body of [{ data, next: 'more' }, { data, count: data.length + 1 },
            { data: [...data, data[0]] }, { data: [] }, { data: [{ ...data[0], player_id: ' ' }] },
            { data: [{ ...data[0], season: 2001 }] }, { data: [{ ...data[0], TEPA: null }] }]) {
            respond = () => Response.json(body);
            const { a, cacheSets, headers } = page('passing');
            const result = await loadAllTime(a, 'nfl');
            expect('rows' in result && result.rows).toBeNull();
            expect(cacheSets).toEqual([false]);
            expect(headers.get('Cache-Control')).toBe('no-store');
        }
        respond = () => Response.json({ data, count: data.length, next: null });
        const result = await loadAllTime(page('passing').a, 'nfl');
        expect('rows' in result && result.rows).toEqual(data);
    });

    test('ignored sort, rank and sample filters cannot promote an unqualified player-season', async () => {
        const { nfl_passing: data } = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url), 'utf8'));
        const read = (metric: string, rows: unknown[]) => {
            respond = () => Response.json({ data: rows });
            return retrieveAllTimePlayerSeasons({ category: SummaryType.PASSING, metric, league: 'nfl' });
        };
        const [first, second] = data;
        expect(await read('TEPA', [second, first])).toBeNull();
        expect(await read('dropbacks', [{ ...first, TEPA_rank: null }])).toBeNull();
        expect(await read('EPAplay', [{ ...first, EPAplay_rank: null }])).toBeNull();
        expect(await read('EPAplay', [{ ...first, dropbacks: 149 }])).toBeNull();
        const qualified = { ...first, dropbacks: 150, EPAplay_rank: 1.5 };
        expect(await read('EPAplay', [qualified])).toEqual([qualified]);
        expect(await read('dropbacks', [first])).toEqual([first]);
    });

    test('a full top 100 can stop even when there are more qualifiers', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/neighbors-ranked-rows.json', import.meta.url), 'utf8')).cfb_passing_2024;
        const data = rows.toSorted((a: { TEPA: number }, b: { TEPA: number }) => b.TEPA - a.TEPA).slice(0, 100);
        expect(data).toHaveLength(100);
        respond = () => Response.json({ data, count: 100, next: 'more' });
        const result = await loadAllTime(page('passing').a, 'cfb');
        expect('rows' in result && result.rows).toEqual(data);
    });

    test('a good board is cached like the season boards', async () => {
        const { a, cacheSets, headers } = page('rushing');
        const r = await loadAllTime(a, 'nfl');
        expect('rows' in r && r.rows).toEqual([rushing]);
        expect(cacheSets).toEqual([ALL_TIME_CACHE]);
        expect(ALL_TIME_CACHE).toEqual({ maxAge: 60 * 60 * 24 * 3, tags: ['season'] });
        expect(headers.get('Cache-Control')).toBeNull();
    });

    test('an unknown category reads nothing and sets nothing', async () => {
        const { a, cacheSets } = page('defense');
        expect(await loadAllTime(a, 'cfb')).toEqual({ notFound: true });
        expect(seen).toHaveLength(0);
        expect(cacheSets).toHaveLength(0);
    });

    test('isAllTimePath matches both leagues, segment-exact', () => {
        for (const p of ['/all-time', '/all-time/players/passing', '/nfl/all-time/players/receiving']) expect(isAllTimePath(p), p).toBe(true);
        for (const p of ['/', '/all-timex', '/year/2025/players/passing', '/nfl', '/players/123']) expect(isAllTimePath(p), p).toBe(false);
    });
});

async function run(path: string, cookie: string | null, cookieName: string = PREVIEW_COOKIE) {
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie: `${cookieName}=${cookie}` } : {} }),
        locals: {}, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return rewrittenTo;
}

describe('the all-time-leaderboards flag', () => {
    test('is on', () => { expect(FLAGS['all-time-leaderboards']).toBe('on'); });

    test('a public viewer gets the board; flag off (admin override), the 404', async () => {
        const admin = await mintAdminCookie('test-secret');
        for (const p of ['/all-time/players/passing', '/all-time/players/rushing?sort=EPAplay', '/nfl/all-time/players/receiving']) {
            expect(await run(p, null), p).toBeUndefined();
            const off = `${p}${p.includes('?') ? '&' : '?'}flags=all-time-leaderboards:off`;
            expect(await run(off, admin, ADMIN_COOKIE), off).toBe('/404');
        }
        expect(await run('/year/2025/players/passing', null)).toBeUndefined();
        expect(await run('/year/2025/players/passing?flags=all-time-leaderboards:off', admin, ADMIN_COOKIE)).toBeUndefined();
    });

    test('a header entry per league for the public viewer; flag off (override), none', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const render = (locals: object) => container.renderToString(Header, { locals: locals as App.Locals });
        const off = { flagOverrides: { 'all-time-leaderboards': false } };
        expect(await render({ league: 'cfb', ...off })).not.toContain('/all-time/');
        expect(await render({ league: 'nfl', ...off })).not.toContain('/all-time/');
        expect(await render({ league: 'cfb' })).toContain('href="/all-time/players/passing"');
        expect(await render({ league: 'nfl' })).toContain('href="/nfl/all-time/players/passing"');
    }, 60_000);

    test('the sitemap lists the boards in both leagues now that the flag is on', async () => {
        const xml = await ((sitemap as any)({} as any) as Response).text();
        expect(xml).toContain('/all-time/players/passing</loc>');
        expect(xml).toContain('/nfl/all-time/players/passing</loc>');
    });
});
