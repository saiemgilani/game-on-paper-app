import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn } from './helpers/columnPicker';
import { loadGzJson } from './helpers/tables';
import { formatUsage, usageSort, USAGE_COLUMNS, USAGE_METRICS } from '../src/utils/usageBoard';
import { isPlusGatedPage, PLUS_TEASER_ROWS, plusTeaserPage } from '../src/utils/plus';

// USAGE-LB, 'usage-leaderboard': the season Usage board from sdv-py's usage_players, on real Data API captures
// (fixtures/README.md, usage-board-*): 2025 college (the top 600 by touch share past the floor, and the season's FBS
// team_summaries ids) and 2025 NFL (the top 150). Every request goes through the mocked wrappedFetch.
const CFB = loadGzJson('usage-board-cfb-2025.json.gz') as { usage_players: any[]; team_summaries: any[] };
const NFL = loadGzJson('usage-board-nfl-2025.json.gz') as { usage_players: any[] };
const seen: URL[] = [];
let respond: (url: URL) => Response;
const json = (data: unknown) => new Response(JSON.stringify({ data, next: null }), { status: 200 });
const capture = (url: URL) => {
    const table = url.pathname.split('/').pop();
    if (table === 'team_summaries') return json(CFB.team_summaries);
    const rows = (url.pathname.includes('/nfl/') ? NFL : CFB).usage_players;
    return json(rows.slice(0, Number(url.searchParams.get('limit'))));
};
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        const u = new URL(String(url));
        seen.push(u);
        return respond(u);
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
beforeEach(() => { seen.length = 0; respond = capture; });

describe('retrieveUsageLeaders', () => {
    test('college: the floor, the sort and the columns; FBS players only, cut at 150', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        const rows = (await retrieveUsageLeaders(2025, 'touch_share', 'cfb'))!;
        const u = seen.find((x) => x.pathname.endsWith('/cfb/usage_players'))!;
        expect(Object.fromEntries(u.searchParams)).toMatchObject({ season: '2025', opportunities__gte: '30', order: '-touch_share', limit: '600', select: USAGE_COLUMNS.join(',') });
        expect(seen.some((x) => x.pathname.endsWith('/cfb/team_summaries'))).toBe(true);
        const fbs = new Set(CFB.team_summaries.map((t) => String(t.team_id)));
        expect(rows).toHaveLength(150);
        expect(rows.every((r) => fbs.has(String(r.pos_team_id)))).toBe(true);
        // the capture's FCS rows are gone (North Dakota State, 2449, is in the top 600), and the order is the read's
        expect(CFB.usage_players.some((r) => r.pos_team_id === 2449)).toBe(true);
        expect(rows.some((r) => r.pos_team_id === 2449)).toBe(false);
        expect(rows[0].player_name).toBe('Emmett Johnson');
        expect(rows.map((r) => r.touch_share)).toEqual(rows.map((r) => r.touch_share).toSorted((a, b) => Number(b) - Number(a)));
    });
    test('college: every row named by its school alone, from the FBS read (ACC-2026-0381)', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        const rows = (await retrieveUsageLeaders(2025, 'touch_share', 'cfb'))!;
        expect(seen.find((x) => x.pathname.endsWith('/cfb/team_summaries'))!.searchParams.get('select')).toBe('team_id,pos_team');
        // the capture says "Nebraska Cornhuskers"; the board says "Nebraska"
        expect(CFB.usage_players.find((r) => r.player_name === 'Emmett Johnson').pos_team).toBe('Nebraska Cornhuskers');
        expect(rows[0].pos_team).toBe('Nebraska');
        const school = new Map(CFB.team_summaries.map((t) => [String(t.team_id), t.pos_team]));
        expect(rows.every((r) => r.pos_team === school.get(String(r.pos_team_id)))).toBe(true);
        // a team_summaries row without a name keeps the read's own
        respond = (u) => (u.pathname.endsWith('team_summaries') ? json(CFB.team_summaries.map((t) => (t.team_id === 158 ? { team_id: 158 } : t))) : capture(u));
        expect((await retrieveUsageLeaders(2021, 'touch_share', 'cfb'))![0].pos_team).toBe('Nebraska Cornhuskers');
    });
    test('college, another sort: the read orders by it', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        expect(await retrieveUsageLeaders(2025, 'epa_per_opportunity', 'cfb')).toHaveLength(150);
        expect(seen.find((x) => x.pathname.endsWith('/cfb/usage_players'))!.searchParams.get('order')).toBe('-epa_per_opportunity');
    });
    test('NFL: one read, no FBS list', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        const rows = (await retrieveUsageLeaders(2025, 'target_share', 'nfl'))!;
        expect(seen.map((x) => x.pathname.split('/').slice(-2).join('/'))).toEqual(['nfl/usage_players']);
        expect(seen[0].searchParams.get('order')).toBe('-target_share');
        expect(seen[0].searchParams.get('limit')).toBe('150');
        expect(rows).toHaveLength(150);
    });
    test('a failed read, a failed FBS list or an empty one: null, never an unfiltered board', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        respond = () => new Response('nope', { status: 500 });
        expect(await retrieveUsageLeaders(2024, 'touch_share', 'cfb')).toBeNull();
        respond = (u) => (u.pathname.endsWith('team_summaries') ? new Response('nope', { status: 500 }) : capture(u));
        expect(await retrieveUsageLeaders(2023, 'touch_share', 'cfb')).toBeNull();
        respond = (u) => (u.pathname.endsWith('team_summaries') ? json([]) : capture(u));
        expect(await retrieveUsageLeaders(2022, 'touch_share', 'cfb')).toBeNull();
    });
});

describe('usageBoard', () => {
    test('formatUsage: shares as percents, counts whole, EPA to two places, missing blank', () => {
        expect(formatUsage('touch_share', 0.48360655737704916)).toBe('48.4%');
        expect(formatUsage('opportunities', 309)).toBe('309');
        expect(formatUsage('epa_per_opportunity', 0.42163)).toBe('0.42');
        expect(formatUsage('games', 12)).toBe('12');
        expect([null, undefined, '', 'x', NaN].map((v) => formatUsage('touch_share', v))).toEqual(['', '', '', '', '']);
    });
    test('usageSort: a board column, else touch share', () => {
        expect(usageSort('target_share')).toBe('target_share');
        expect([null, '', 'TEPA', 'constructor', 'games'].map(usageSort)).toEqual(Array(5).fill('touch_share'));
    });
});

describe('prepareUsageRead', () => {
    const astro = () => ({ cache: { set: vi.fn() }, response: { headers: new Headers() }, locals: {} }) as any;
    test('rows: cacheable; a failed or empty read: no-store', async () => {
        const { prepareUsageRead } = await import('../src/routes/leaderboards');
        const a = astro();
        expect((await prepareUsageRead(a, 'nfl', 2025, 'touch_share')).rows).toHaveLength(150);
        expect(a.response.headers.get('Cache-Control')).toBeNull();
        respond = () => new Response('nope', { status: 500 });
        const b = astro();
        expect((await prepareUsageRead(b, 'nfl', 2021, 'touch_share')).rows).toBeNull();
        expect(b.response.headers.get('Cache-Control')).toBe('no-store');
        respond = () => json([]);
        const c = astro();
        expect((await prepareUsageRead(c, 'nfl', 2020, 'touch_share')).rows).toEqual([]);
        expect(c.response.headers.get('Cache-Control')).toBe('no-store');
    });
});

describe('preparePlayerCategory', () => {
    const astro = (league: string, on: boolean, query = '') => ({ params: { year: '2025', category: 'usage' }, url: new URL(`https://gameonpaper.com/year/2025/players/usage${query}`),
        locals: { league, flagOverrides: { 'usage-leaderboard': on } }, cache: { set: vi.fn() }, response: { headers: new Headers() } }) as any;
    test('off: a 404, as today; on: the board, touch share by default and a bad sort falls back', async () => {
        const { preparePlayerCategory } = await import('../src/routes/leaderboards');
        expect(preparePlayerCategory(astro('cfb', false), 'cfb')).toEqual({ notFound: true });
        expect(preparePlayerCategory(astro('nfl', false), 'nfl')).toEqual({ notFound: true });
        expect(preparePlayerCategory(astro('cfb', true), 'cfb')).toMatchObject({ season: 2025, category: 'usage', metric: 'touch_share' });
        expect(preparePlayerCategory(astro('nfl', true, '?sort=rz_touches'), 'nfl')).toMatchObject({ category: 'usage', metric: 'rz_touches' });
        expect(preparePlayerCategory(astro('cfb', true, '?sort=TEPA'), 'cfb')).toMatchObject({ metric: 'touch_share' });
    });
    test('the sitemap lists the boards only once the flag is on, from 2005', async () => {
        const { FLAGS } = await import('../src/utils/features');
        const { GET } = await import('../src/pages/sitemap.xml');
        const xml = async () => (await GET({} as Parameters<typeof GET>[0])).text();
        expect(await xml()).not.toContain('/players/usage');
        const was = FLAGS['usage-leaderboard'];
        (FLAGS as any)['usage-leaderboard'] = 'on';
        try {
            const on = await xml();
            expect(on).toContain('/year/2005/players/usage</loc>');
            expect(on).toContain('/nfl/year/2025/players/usage</loc>');
            expect(on).not.toContain('/year/2004/players/usage</loc>');
        } finally { (FLAGS as any)['usage-leaderboard'] = was; }
    });
    test('before 2005 (targets credited only on a catch): a 404', async () => {
        const { preparePlayerCategory } = await import('../src/routes/leaderboards');
        const at = (year: string) => ({ ...astro('nfl', true), params: { year, category: 'usage' } });
        expect(preparePlayerCategory(at('2004'), 'nfl')).toEqual({ notFound: true });
        expect(preparePlayerCategory(at('2005'), 'nfl')).toMatchObject({ season: 2005 });
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('the page files', () => {
    const page = async (league: 'cfb' | 'nfl', on: boolean, year = '2025') => {
        const mod = league === 'cfb' ? await import('../src/pages/year/[year]/players/[category].astro') : await import('../src/pages/nfl/year/[year]/players/[category].astro');
        const path = `${league === 'nfl' ? '/nfl' : ''}/year/${year}/players/usage`;
        return container.renderToResponse(mod.default, { params: { year, category: 'usage' }, request: new Request(`https://gameonpaper.com${path}`),
            locals: { league, flagOverrides: { 'usage-leaderboard': on } } as any });
    };
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] on: the Usage board, read through the route`, async () => {
            const res = await page(league, true);
            expect(res.status).toBe(200);
            const html = await res.text();
            expect(html).toContain('id="usage-board"');
            expect(html).toContain(league === 'cfb' ? 'Emmett Johnson' : 'Christian McCaffrey');
            const team = league === 'nfl' ? 'nfl/500/sf.png' : 'ncaa/500/158.png';
            expect(html).toContain(`<source media="screen and (prefers-color-scheme: dark)" srcset="https://a.espncdn.com/combiner/i?img=/i/teamlogos/${team.replace('/500/', '/500-dark/')}&amp;w=100&amp;h=100"`);
            expect(html).toContain(`<img class="me-md-2" width="20" height="20" src="https://a.espncdn.com/combiner/i?img=/i/teamlogos/${team}&amp;w=100&amp;h=100"`);
            const images = [...html.matchAll(/<img class="me-md-2"[^>]+>/g)];
            expect(images.length).toBeGreaterThan(12);
            expect(images.filter(([tag]) => !tag.includes('loading="lazy"'))).toHaveLength(12);
            if (league === 'cfb') {
                expect(html).toContain('srcset="/assets/img/gt-old-gold-dark.png"');
                expect(html).toContain('src="/assets/img/gt-old-gold.png" data-fallback="team" alt="Georgia Tech"');
                expect(html).toContain('src="/assets/img/ennui-uga.png" data-fallback="team" alt="Georgia"');
            }
            expect(seen.some((u) => u.pathname.endsWith(`/${league}/usage_players`))).toBe(true);
        });
        test(`[${league}] off: the 404 rewrite, as today, and no usage read`, async () => {
            // the container has no /404 page to rewrite to, so the rewrite surfaces as this error
            await expect(page(league, false)).rejects.toThrow(/route \/404/);
            expect(seen.some((u) => u.pathname.endsWith('/usage_players'))).toBe(false);
        });
    }
});

describe('the Usage board page', () => {
    test('college: the rows in order, the sorted column marked, every head a sort link, the select on Usage', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        const rows = await retrieveUsageLeaders(2025, 'touch_share', 'cfb');
        const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
        const html = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows },
            request: new Request('https://gameonpaper.com/year/2025/players/usage'), locals: { league: 'cfb', flagOverrides: { 'usage-leaderboard': true } } as any });
        expect(html).toContain('data-flag="usage-leaderboard"');
        const body = html.slice(html.indexOf('id="usage-board"'));
        expect(body.match(/<tr>/g)).toHaveLength(151);
        expect(body.indexOf('Emmett Johnson')).toBeLessThan(body.indexOf('Austyn Dendy'));
        expect(body).toContain('>48.4%</td>');
        for (const k of Object.keys(USAGE_METRICS)) expect(body).toContain(`href="/year/2025/players/usage?sort=${k}"`);
        expect(body).toContain('aria-current="true">Touch Share</a>');
        // phones: the sorted value right after the player, the original column and the team name hidden below md
        const first = body.slice(body.indexOf('Emmett Johnson'), body.indexOf('</tr>', body.indexOf('Emmett Johnson')));
        expect(first).toMatch(/<\/a><\/td>\s*<td class="text-center fw-bold d-md-none">48\.4%<\/td>/);
        expect(first).toContain('<td class="text-center fw-bold d-none d-md-table-cell">48.4%</td>');
        expect(first).toContain('<span class="d-none d-md-inline">Nebraska</span>');
        expect(html).not.toContain('<option value="/year/2004/players/usage');
        // the selects: Usage chosen, the season keeps the sort, the metric select's choice is the sort
        expect(html).toContain('<option value="/year/2025/players/usage" selected>Usage</option>');
        expect(html).toContain('<option value="/year/2024/players/usage?sort=touch_share"');
        expect(html).toMatch(/<option value="\/year\/2025\/players\/usage\?sort=touch_share" selected/);
        expect(html).not.toContain('PlayerMetricDropdown');
    });
    test("an admin's override rides along on the sort links; no stamp over a failed read", async () => {
        const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
        const pin = { version: '2026-12-10T12:00:00Z', held: true };
        const render = (rows: unknown) => container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows, pin },
            request: new Request('https://gameonpaper.com/year/2025/players/usage?admin_view=preview&flags=usage-leaderboard:on'), locals: { league: 'cfb' } as any });
        expect(await render(CFB.usage_players.slice(0, 3))).toContain('href="/year/2025/players/usage?sort=target_share&amp;admin_view=preview&amp;flags=usage-leaderboard%3Aon"');
        expect(await render(null)).not.toContain(pin.version);
    });
    test('the other season boards link it with the flag on, and not with it off', async () => {
        vi.doMock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()),
            retrievePlayerSummaries: async () => [], retrieveSeasonConferences: async () => [], retrievePercentiles: async () => [], sdvIngestStamp: async () => undefined }));
        const { default: Board } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const render = (on: boolean, { league = 'cfb', week, query = '' }: { league?: string; week?: number; query?: string } = {}) => container.renderToString(Board, {
            props: { season: 2025, category: 'rushing', metric: 'EPAplay', ...(week ? { weekRead: { weeks: [week], week, read: null } } : {}) },
            request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/2025/players/rushing${query}`), locals: { league, flagOverrides: { 'usage-leaderboard': on } } as any });
        expect(await render(true)).toContain('<a href="/year/2025/players/usage">Usage board</a>');
        expect(await render(false)).not.toContain('usage-leaderboard');
        // the NFL's says playoffs count; an admin's override rides along; a week's board has no link
        expect(await render(true, { league: 'nfl' })).toMatch(/<a href="\/nfl\/year\/2025\/players\/usage">Usage board<\/a>[^<]*playoffs included/);
        expect(await render(true, { query: '?admin_view=preview&flags=usage-leaderboard:on' })).toContain('<a href="/year/2025/players/usage?admin_view=preview&amp;flags=usage-leaderboard%3Aon">Usage board</a>');
        expect(await render(true, { week: 3 })).not.toContain('usage-leaderboard');
        vi.doUnmock('../src/resources/sdv');
    });
    test('a Plus page (owner 2026-12-12): without Plus the teaser and the first rows, with Plus the whole table', async () => {
        const { retrieveUsageLeaders } = await import('../src/resources/sdv');
        const rows = (await retrieveUsageLeaders(2025, 'touch_share', 'cfb'))!;
        const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
        const flagOverrides = { 'usage-leaderboard': true, 'gop-plus': true, 'plus-teasers': true };
        const url = 'https://gameonpaper.com/year/2025/players/usage';
        // the gate (utils/plus.ts) holds the board, college and NFL, from 2005, and teases it
        expect(isPlusGatedPage('/year/2025/players/usage', { flagOverrides })).toBe(true);
        expect(isPlusGatedPage('/nfl/year/2025/players/usage/', { flagOverrides })).toBe(true);
        expect(plusTeaserPage('/year/2025/players/usage', { flagOverrides })).toBe(true);
        expect(isPlusGatedPage('/year/2004/players/usage', { flagOverrides })).toBe(false);
        expect(isPlusGatedPage('/nfl/year/2025/players/usage', { flagOverrides: { ...flagOverrides, nfl: false } })).toBe(false);
        expect(isPlusGatedPage('/year/2025/players/usage', { flagOverrides: { ...flagOverrides, 'usage-leaderboard': false } })).toBe(false);
        expect(isPlusGatedPage('/year/2025/players/rushing', { flagOverrides })).toBe(false);
        // a reader without Plus: the middleware sets locals.plusTeaser
        const teaser = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows },
            request: new Request(url), locals: { league: 'cfb', flagOverrides, plusTeaser: true } as any });
        const tbody = (html: string) => html.slice(html.indexOf('id="usage-board"'), html.indexOf('</tbody>'));
        expect(tbody(teaser).match(/<tr>/g)).toHaveLength(PLUS_TEASER_ROWS + 1);
        expect(teaser).toContain('id="plus-teaser"');
        expect(teaser).toContain('See the rest of the 2025 usage leaders with Game on Paper Plus.');
        expect(teaser).toContain('href="/pricing#plus"');
        expect(teaser).toContain('>Usage (Plus)</option>');
        const dataset = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flat().find((x) => [x['@type']].flat().includes('Dataset'));
        expect(dataset(teaser)).toMatchObject({ isAccessibleForFree: false, hasPart: { isAccessibleForFree: false, cssSelector: '.plus-gated' } });
        // no player or logo past the cut reaches the page
        expect(tbody(teaser).match(/href="\/players\//g)).toHaveLength(PLUS_TEASER_ROWS);
        const shownIds = new Set(rows.slice(0, PLUS_TEASER_ROWS).map((s) => String(s.player_id)));
        for (const r of rows.slice(PLUS_TEASER_ROWS)) {
            // by id: Astro escapes an apostrophe in a name, so a name check alone could pass over a leak
            if (!shownIds.has(String(r.player_id))) expect(new RegExp(`/players/${r.player_id}(?!\\d)`).test(teaser), r.player_name).toBe(false);
            expect(teaser.includes(`>${r.player_name}<`), r.player_name).toBe(false);
            if (!rows.slice(0, PLUS_TEASER_ROWS).some((s) => s.pos_team_id === r.pos_team_id)) {
                expect(teaser).not.toContain(`href="/year/2025/team/${r.pos_team_id}"`);
                expect(teaser).not.toContain(`<picture class="team-logo-${r.pos_team_id}"`);
            }
        }
        // a Plus viewer: no teaser flag, the whole board
        const full = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows },
            request: new Request(url), locals: { league: 'cfb', flagOverrides, plus: { email: 'fan@example.com' } } as any });
        expect(tbody(full).match(/<tr>/g)).toHaveLength(rows.length + 1);
        expect(full).not.toContain('plus-teaser');
        // the teaser is the default view only (owner 2026-12-12): no sort link, and the Season and Metric selects are off;
        // a Plus viewer keeps every view
        expect(teaser).not.toMatch(/href="[^"]*\?sort=/);
        const locked = teaser.match(/<select[^>]*aria-label="(Season|Metric)"[^>]*>/g)!;
        expect(locked).toHaveLength(2);
        expect(locked.every((t) => /\sdisabled\b/.test(t))).toBe(true);
        expect(teaser).toMatch(/<th[^>]*aria-sort="descending"[^>]*>Touch Share/);
        expect(teaser).not.toMatch(/<select[^>]*aria-label="Category"[^>]*\sdisabled/);
        expect(full).toMatch(/href="[^"]*\?sort=target_share"/);
        expect(full).not.toMatch(/<select[^>]*\sdisabled/);
        expect(dataset(full).isAccessibleForFree).toBe(true);
        // a board no longer than the teaser is shown whole, with no card
        const short = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows: rows.slice(0, PLUS_TEASER_ROWS) },
            request: new Request(url), locals: { league: 'cfb', flagOverrides, plusTeaser: true } as any });
        expect(short).not.toContain('plus-teaser');
        expect(tbody(short).match(/<tr>/g)).toHaveLength(PLUS_TEASER_ROWS + 1);
        expect(dataset(short).isAccessibleForFree).toBe(true);
    });
    test('promoted with gop-plus: the boards skip Workers Caching, and leave the sitemap only while Plus redirects', async () => {
        const { FLAGS } = await import('../src/utils/features');
        const { skipsCache } = await import('../src/utils/cacheKey');
        const { GET } = await import('../src/pages/sitemap.xml');
        const sitemap = async () => ((GET as any)({} as any) as Response).text();
        const was = { plus: FLAGS['gop-plus'], t: FLAGS['plus-teasers'], u: FLAGS['usage-leaderboard'] };
        try {
            FLAGS['gop-plus'] = 'on'; FLAGS['usage-leaderboard'] = 'on'; FLAGS['plus-teasers'] = 'off';
            expect(skipsCache(new Request('https://gameonpaper.com/year/2025/players/usage'))).toBe(true);
            expect(skipsCache(new Request('https://gameonpaper.com/nfl/year/2025/players/usage'))).toBe(true);
            expect(await sitemap()).not.toContain('/players/usage</loc>');
            FLAGS['plus-teasers'] = 'on';
            // the teaser is the default view only (owner 2026-12-12): every other season redirects there, so only this season's is listed
            const { METRIC_YEAR } = await import('../src/utils/constants');
            const teased = await sitemap();
            expect(teased).toContain(`<loc>https://gameonpaper.com/year/${METRIC_YEAR}/players/usage</loc>`);
            expect(teased).toContain(`<loc>https://gameonpaper.com/nfl/year/${METRIC_YEAR}/players/usage</loc>`);
            expect(teased).not.toContain('<loc>https://gameonpaper.com/year/2025/players/usage</loc>');
            expect(teased).not.toContain('<loc>https://gameonpaper.com/nfl/year/2025/players/usage</loc>');
            // free (gop-plus off): every season, as before
            FLAGS['gop-plus'] = 'preview';
            expect(await sitemap()).toContain('<loc>https://gameonpaper.com/year/2025/players/usage</loc>');
            FLAGS['gop-plus'] = 'on';
            FLAGS['usage-leaderboard'] = 'preview';
            expect(skipsCache(new Request('https://gameonpaper.com/year/2025/players/usage'))).toBe(false);
        } finally {
            FLAGS['gop-plus'] = was.plus; FLAGS['plus-teasers'] = was.t; FLAGS['usage-leaderboard'] = was.u;
        }
    });
    test('a failed read says so; an empty one says nothing qualifies', async () => {
        const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
        const render = (rows: unknown) => container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/usage'), locals: { league: 'nfl' } as any });
        expect(await render(null)).toContain('id="usage-unavailable"');
        expect(await render([])).toContain('No player has min. 30 opportunities');
    });
});

test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
    const { retrieveUsageLeaders } = await import('../src/resources/sdv');
    const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
    const url = 'https://gameonpaper.com/year/2025/players/usage';
    const html = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows: await retrieveUsageLeaders(2025, 'touch_share', 'cfb') },
        request: new Request(url), locals: { league: 'cfb', preview: true } as any });
    await checkEveryColumn(html, url, { locked: ['Touch Share'] });
}, 60_000);
