import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { loadGzJson, parseTable, text } from './helpers/tables';

// CFBE-6 conference ladder: the ranking (against a real Data API capture, test/fixtures/cfb-conference-ladder.json.gz,
// 2004-2026 team_summaries), the read, the page and the 'cfb-conference-ladder' gate.
const fixture = loadGzJson('cfb-conference-ladder.json.gz');
const seen: string[] = [];
let respond: () => Response = () => new Response(JSON.stringify({ data: fixture.data }), { status: 200 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        return respond();
    },
}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { onRequest } from '../src/middleware';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';
import { FLAGS } from '../src/utils/features';
import { conferenceSeasons, isConferenceLadderPath, ladder, LADDER_COLORS, type ConferenceSeason } from '../src/utils/conferenceLadder';
import { retrieveConferenceLadderRows } from '../src/resources/sdv';
import Header from '../src/components/Header.astro';
import ConferenceLadderPage from '../src/components/conferences/ConferenceLadderPage.astro';
import ConferencesRoute from '../src/pages/conferences.astro';

beforeEach(() => { seen.length = 0; respond = () => new Response(JSON.stringify({ data: fixture.data }), { status: 200 }); });

const stats = conferenceSeasons(fixture.data);
const ranks = (season: number, metric: Parameters<typeof ladder>[1], tier: 'p4' | 'g6') => {
    const b = ladder(stats, metric, tier);
    const i = b.seasons.indexOf(season);
    return Object.fromEntries(b.lines.filter((l) => l.points[i]).map((l) => [l.conference, l.points[i]!]));
};

describe('the ladder', () => {
    test('one row per conference-season: independents dropped, the Pac-10 is the Pac-12', () => {
        expect(stats.some((s) => s.conference === 'FBS Independents')).toBe(false);
        expect(stats.some((s) => s.conference === 'Pac-10')).toBe(false);
        const pac2010 = stats.find((s) => s.season === 2010 && s.conference === 'Pac-12')!;
        expect(pac2010).toMatchObject({ tier: 'p4', teams: 10 });
        expect(new Set(stats.map((s) => s.season)).size).toBe(23);
    });

    // spot-checked against the same capture by an independent script (Python, not this module)
    test('2025 Power 4 by Net Adj EPA/Play: SEC, Big Ten, Big 12, ACC', () => {
        const r = ranks(2025, 'net_adj_epa', 'p4');
        expect(Object.fromEntries(Object.entries(r).map(([c, p]) => [c, p.rank]))).toEqual({ SEC: 1, 'Big Ten': 2, 'Big 12': 3, ACC: 4 });
        expect(r.SEC.value).toBeCloseTo(0.196, 3);
        expect(r.SEC).toMatchObject({ of: 4, teams: 16 });
        expect(r['Big Ten'].teams).toBe(18);
    });

    test('before 2024 the Pac-12 is a Power conference; the Big East (to 2012) is a Group one', () => {
        const p = ranks(2008, 'net_adj_epa', 'p4');
        expect(Object.keys(p).sort()).toEqual(['ACC', 'Big 12', 'Big Ten', 'Pac-12', 'SEC']);
        expect(p['Big 12'].rank).toBe(1);
        expect(p['Pac-12']).toMatchObject({ rank: 5, of: 5 });
        const g = ranks(2010, 'net_adj_epa', 'g6');
        expect(g['Big East']).toMatchObject({ rank: 1, of: 6, teams: 8 });
        expect(g['Mid-American'].rank).toBe(6);
        expect(ranks(2010, 'net_adj_epa', 'p4')['Big East']).toBeUndefined();
    });

    test('a defense ranks lower-is-better', () => {
        const r = ranks(2023, 'adj_def_epa', 'p4');
        expect(r['Big Ten'].rank).toBe(1);
        expect(r['Big Ten'].value).toBeCloseTo(-0.0729, 4);
        expect(r['Big 12'].rank).toBe(5);
    });

    test('from 2024 the two-team Pac-12 is a Group conference, and its line breaks between presets', () => {
        const g = ranks(2024, 'adj_off_epa', 'g6');
        expect(g['Pac-12']).toMatchObject({ rank: 1, of: 6, teams: 2 });
        const power = ladder(stats, 'net_adj_epa', 'p4');
        const pac = power.lines.find((l) => l.conference === 'Pac-12')!;
        expect(pac.points[power.seasons.indexOf(2023)]).not.toBeNull();
        expect(pac.points[power.seasons.indexOf(2024)]).toBeNull();
    });

    test('colour follows the conference: the Pac-12 keeps its slot in both presets, and no preset repeats a slot', () => {
        for (const tier of ['p4', 'g6'] as const) {
            const { lines } = ladder(stats, 'net_adj_epa', tier);
            expect(new Set(lines.map((l) => l.slot)).size, tier).toBe(lines.length);
            expect(Math.max(...lines.map((l) => l.slot))).toBeLessThan(LADDER_COLORS.light.length);
            expect(lines.find((l) => l.conference === 'Pac-12')!.slot).toBe(4);
        }
    });

    test("a team counts where its season's row puts it: Notre Dame's 2020 is an ACC team-season", () => {
        const acc = stats.find((s) => s.season === 2020 && s.conference === 'ACC')!;
        expect(acc.teams).toBe(15);
        expect(fixture.data.some((r: any) => r.season === 2020 && r.team_id === 87 && r.conference === 'ACC')).toBe(true);
    });

    test("a point's team count is the teams with a value, not every member (2004 has null ratings)", () => {
        const sb = stats.find((s) => s.season === 2004 && s.conference === 'Sun Belt')!;
        expect(sb).toMatchObject({ teams: 9, counts: { net_adj_epa: 7 } });
        expect(ranks(2004, 'net_adj_epa', 'g6')['Sun Belt'].teams).toBe(7);
    });

    test('a tie shares the better rank', () => {
        const tied: ConferenceSeason[] = ['A', 'B', 'C'].map((c, i) => ({ season: 2030, conference: c, tier: 'g6', teams: 10, values: { net_adj_epa: i === 2 ? 0 : 0.1, adj_off_epa: null, adj_def_epa: null }, counts: { net_adj_epa: 10, adj_off_epa: 0, adj_def_epa: 0 } }));
        const { lines } = ladder(tied, 'net_adj_epa', 'g6');
        expect(lines.map((l) => l.points[0]?.rank)).toEqual([1, 1, 3]);
        expect(ladder(tied, 'adj_off_epa', 'g6').lines).toEqual([]);
    });
});

describe('the read', () => {
    test('one team_summaries read, every season since 2004, only the columns it needs', async () => {
        const rows = await retrieveConferenceLadderRows();
        expect(rows).toHaveLength(fixture.data.length);
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.pathname).toMatch(/\/team_summaries$/);
        expect(u.searchParams.has('season')).toBe(false);
        expect(u.searchParams.get('season__gte')).toBe('2004');
        expect(u.searchParams.get('division')).toBe('fbs');
        expect(u.searchParams.get('order')).toBe('season');
        expect(u.searchParams.get('select')).toBe('season,team_id,pos_team,conference,net_adj_epa,adj_off_epa,adj_def_epa,net_adj_epa_rank,adj_off_epa_rank,adj_def_epa_rank');
        expect(Number(u.searchParams.get('limit'))).toBeGreaterThan(2907);
    });

    test('a failed read is null, not an empty ladder', async () => {
        respond = () => new Response('nope', { status: 500 });
        expect(await retrieveConferenceLadderRows()).toBeNull();
    });

    test('so is an empty answer', async () => {
        respond = () => new Response('{"data":[]}', { status: 200 });
        expect(await retrieveConferenceLadderRows()).toBeNull();
    });
});

describe('the page', () => {
    const render = async (Component: any, props: Record<string, unknown> = {}) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToString(Component, { props, request: new Request('https://gameonpaper.com/conferences'), locals: { league: 'cfb', flagOverrides: { 'cfb-conference-ladder': true } } as any });
    };

    test('the chart island, its controls, and the Power 4 table (newest season first)', async () => {
        const html = await render(ConferenceLadderPage, { stats, stamp: null });
        expect(html).toContain('<h1 class="h3">Conference Ladder</h1>');
        expect(text(html)).toContain('Seasons covered: 2004 to 2026');
        expect(html).toMatch(/<astro-island[^>]*ConferenceLadderChart[^>]*client="idle"/);
        expect(html).toContain('height: 420px');
        expect(html).toMatch(/aria-pressed="true"[^>]*>Power 4</);
        expect(html).toContain('>Group of 6</button>');
        expect(html).toContain('<option value="adj_def_epa">Def Adj EPA/Play</option>');
        const t = parseTable(html);
        const body = t.rows.slice(1);
        expect(t.headers).toEqual(['Season', 'ACC', 'Big 12', 'Big Ten', 'SEC', 'Pac-12']);
        // independent Python over the capture: 2026 SEC .2014, Big Ten .1367, Big 12 .1165, ACC .0330
        expect(body[0]).toEqual(['2026', '4 of 4', '3 of 4', '2 of 4', '1 of 4', '-']);
        expect(body[1]).toEqual(['2025', '4 of 4', '3 of 4', '2 of 4', '1 of 4', '-']);
        expect(body.find((r) => r[0] === '2008')).toEqual(['2008', '4 of 5', '1 of 5', '3 of 5', '2 of 5', '5 of 5']);
        expect(body.at(-1)![0]).toBe('2004');
        expect(body).toHaveLength(23);
    }, 30_000);

    test('a failed read says the ladder is unavailable', async () => {
        const html = await render(ConferenceLadderPage, { stats: null, stamp: null });
        expect(html).toContain('id="conference-ladder-unavailable"');
        expect(html).not.toContain('ConferenceLadderChart');
    }, 30_000);

    test('the route reads once and draws the ladder from it', async () => {
        const html = await render(ConferencesRoute);
        expect(seen.filter((u) => u.includes('/team_summaries'))).toHaveLength(1);
        expect(parseTable(html).rows[2]).toEqual(['2025', '4 of 4', '3 of 4', '2 of 4', '1 of 4', '-']);
    }, 30_000);

    test('the route, when the read fails: the unavailable note, never cached', async () => {
        respond = () => new Response('nope', { status: 500 });
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const res = await container.renderToResponse(ConferencesRoute, { request: new Request('https://gameonpaper.com/conferences'), locals: { league: 'cfb' } as any });
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.text()).toContain('id="conference-ladder-unavailable"');
    }, 30_000);
});

async function run(path: string, cookie: string | null) {
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {} }),
        locals: {}, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return rewrittenTo;
}

describe("the 'cfb-conference-ladder' flag", () => {
    test('is preview', () => { expect(FLAGS['cfb-conference-ladder']).toBe('preview'); });

    test('the path, segment-exact', () => {
        for (const p of ['/conferences', '/conferences/']) expect(isConferenceLadderPath(p), p).toBe(true);
        for (const p of ['/', '/conference', '/conferencesx', '/nfl/conferences', '/teams']) expect(isConferenceLadderPath(p), p).toBe(false);
    });

    test('a public viewer gets the 404; flag on (admin override), the page', async () => {
        const admin = await mintAdminCookie('test-secret');
        expect(await run('/conferences', null)).toBe('/404');
        expect(await run('/conferences?flags=cfb-conference-ladder:on', admin)).toBeUndefined();
        expect(await run('/teams', null)).toBeUndefined();
    });

    test('a college header entry when on; none for the NFL or when off', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const render = (locals: object) => container.renderToString(Header, { locals: locals as App.Locals });
        const on = { flagOverrides: { 'cfb-conference-ladder': true } };
        expect(await render({ league: 'cfb', ...on })).toContain('<a class="dropdown-item" href="/conferences" id="nav-conference-ladder">Conferences</a>');
        expect(await render({ league: 'nfl', ...on })).not.toContain('/conferences');
        expect(await render({ league: 'cfb' })).not.toContain('/conferences');
    });
});
