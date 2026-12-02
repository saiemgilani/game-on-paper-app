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
import { conferenceSeasons, isConferenceLadderPath, isRanked, ladder, ladderCell, LADDER_COLORS, LADDER_METRIC_KEYS, MIN_RANKED_TEAMS, type ConferenceSeason } from '../src/utils/conferenceLadder';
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

    test('from 2024 the Pac-12 is a Group conference, and its line breaks between presets', () => {
        const power = ladder(stats, 'net_adj_epa', 'p4');
        const pac = power.lines.find((l) => l.conference === 'Pac-12')!;
        expect(pac.points[power.seasons.indexOf(2023)]).not.toBeNull();
        expect(pac.points[power.seasons.indexOf(2024)]).toBeNull();
        // a season outside the preset is a plain gap, not "not ranked"
        expect(pac.notRanked[power.seasons.indexOf(2024)]).toBeNull();
    });

    // the minimum-size rule (MIN_RANKED_TEAMS). Expected ranks were worked out outside this module (a Python pass over
    // the same capture ranking the Group conferences with seven or more rated teams by their plain average; the PR's
    // first review reproduced them in a separate Node pass), not read back from ladder().
    test('min size: the bar is seven, and on this capture only the two-team Pac-12 falls under it', () => {
        expect(MIN_RANKED_TEAMS).toBe(7);
        const rest = stats.filter((s) => !(s.conference === 'Pac-12' && (s.season === 2024 || s.season === 2025)));
        expect(Math.min(...rest.map((s) => s.teams))).toBe(MIN_RANKED_TEAMS);
        expect(rest.filter((s) => s.teams === MIN_RANKED_TEAMS).map((s) => `${s.season} ${s.conference}`).sort()).toEqual(['2004 Big East', '2012 Western Athletic']);
        // the bar counts rated teams per metric; every conference-season but the Pac-12's two has at least seven
        // (a new capture with a three-to-six-team conference fails here: the bar of seven then needs a second look)
        for (const m of LADDER_METRIC_KEYS) {
            expect(stats.filter((s) => !isRanked(s, m)).map((s) => `${s.season} ${s.conference} ${s.counts[m]}`), m).toEqual(['2024 Pac-12 2', '2025 Pac-12 2']);
        }
    });

    test('min size: the two-team Pac-12 of 2024 and 2025 is not ranked on any metric, and is marked so', () => {
        for (const metric of LADDER_METRIC_KEYS) {
            const b = ladder(stats, metric, 'g6');
            const pac = b.lines.find((l) => l.conference === 'Pac-12')!;
            for (const season of [2024, 2025]) {
                const i = b.seasons.indexOf(season);
                expect(pac.points[i], `${metric} ${season}`).toBeNull();
                expect(pac.notRanked[i], `${metric} ${season}`).toBe(2);
                expect(b.lines.filter((l) => l.points[i]).every((l) => l.points[i]!.of === 5), `${metric} ${season}`).toBe(true);
            }
            // back to eight teams in 2026: ranked again
            expect(pac.points[b.seasons.indexOf(2026)], metric).not.toBeNull();
            expect(pac.notRanked[b.seasons.indexOf(2026)], metric).toBeNull();
        }
    });

    test("min size: the ladder table's Group of 6 Pac-12 column reads 'not ranked' for 2024 and 2025", () => {
        const b = ladder(stats, 'net_adj_epa', 'g6');
        const pac = b.lines.find((l) => l.conference === 'Pac-12')!;
        const cell = (season: number) => ladderCell(pac, b.seasons.indexOf(season));
        expect([2023, 2024, 2025, 2026].map(cell)).toEqual(['-', 'not ranked', 'not ranked', '1 of 6']);
        const mw = b.lines.find((l) => l.conference === 'Mountain West')!;
        expect(ladderCell(mw, b.seasons.indexOf(2025))).toBe('2 of 5');
    });

    test('min size: its peers rank among themselves: 2024 Group offense was led by the two-team Pac-12, now by the Mountain West', () => {
        const order = (season: number, metric: Parameters<typeof ladder>[1]) =>
            Object.entries(ranks(season, metric, 'g6')).sort((a, b) => a[1].rank - b[1].rank).map(([c, p]) => `${p.rank} ${c}`);
        expect(order(2024, 'adj_off_epa')).toEqual(['1 Mountain West', '2 Sun Belt', '3 American Athletic', '4 Mid-American', '5 Conference USA']);
        expect(order(2025, 'net_adj_epa')).toEqual(['1 American Athletic', '2 Mountain West', '3 Sun Belt', '4 Conference USA', '5 Mid-American']);
        expect(order(2026, 'net_adj_epa')).toEqual(['1 Pac-12', '2 American Athletic', '3 Sun Belt', '4 Mountain West', '5 Conference USA', '6 Mid-American']);
    });

    test('min size: a normal conference is untouched: the Mountain West every season, the seven-team Big East of 2004', () => {
        const mw = stats.filter((s) => s.conference === 'Mountain West');
        expect(mw).toHaveLength(23);
        expect(mw.every((s) => LADDER_METRIC_KEYS.every((m) => isRanked(s, m)))).toBe(true);
        const b = ladder(stats, 'net_adj_epa', 'g6');
        const line = b.lines.find((l) => l.conference === 'Mountain West')!;
        expect(line.notRanked.every((n) => n === null)).toBe(true);
        expect(line.points.every((p) => p !== null)).toBe(true);
        expect(ranks(2004, 'net_adj_epa', 'g6')['Big East']).toMatchObject({ teams: 7 });
    });

    test('min size: a synthetic six-team conference sits out; at seven it ranks', () => {
        const conf = (c: string, teams: number, v: number): ConferenceSeason => ({ season: 2030, conference: c, tier: 'g6', teams, values: { net_adj_epa: v, adj_off_epa: v, adj_def_epa: v }, counts: { net_adj_epa: teams, adj_off_epa: teams, adj_def_epa: teams } });
        const six = ladder([conf('A', 10, 0), conf('B', 6, 1)], 'net_adj_epa', 'g6');
        expect(six.lines.map((l) => [l.conference, l.points[0]?.rank ?? null, l.notRanked[0]])).toEqual([['A', 1, null], ['B', null, 6]]);
        const seven = ladder([conf('A', 10, 0), conf('B', 7, 1)], 'net_adj_epa', 'g6');
        expect(seven.lines.map((l) => [l.conference, l.points[0]?.rank ?? null, l.notRanked[0]])).toEqual([['A', 2, null], ['B', 1, null]]);
        // the sample is the rated teams: nine members with three ratings is not ranked on three; none rated is a gap
        const early = { ...conf('B', 9, 1), counts: { net_adj_epa: 3, adj_off_epa: 0, adj_def_epa: 9 } };
        const thin = (m: Parameters<typeof ladder>[1]) => ladder([conf('A', 10, 0), early], m, 'g6').lines.map((l) => [l.conference, l.points[0]?.rank ?? null, l.notRanked[0]]);
        expect(thin('net_adj_epa')).toEqual([['A', 1, null], ['B', null, 3]]);
        expect(thin('adj_off_epa')).toEqual([['A', 1, null]]);
        expect(thin('adj_def_epa')).toEqual([['A', 1, null], ['B', 2, null]]);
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
        // the size rule, in the method caption and the table's caption
        expect(text(html)).toContain('A conference whose average rests on fewer than 7 FBS teams in a season is not ranked that season. From 2004 to 2026 only the Pac-12 of 2024 and 2025, with two teams, falls under that bar and is not ranked those seasons; the next smallest conferences had 7 (the Big East in 2004, the Western Athletic in 2012).');
        expect(text(html)).toContain('Not ranked: an average on fewer than 7 FBS teams that season.');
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
    test('is public', () => { expect(FLAGS['cfb-conference-ladder']).toBe('on'); });

    test('the path, segment-exact', () => {
        for (const p of ['/conferences', '/conferences/']) expect(isConferenceLadderPath(p), p).toBe(true);
        for (const p of ['/', '/conference', '/conferencesx', '/nfl/conferences', '/teams']) expect(isConferenceLadderPath(p), p).toBe(false);
    });

    test('a public viewer gets the page; flag off (admin override), the 404', async () => {
        const admin = await mintAdminCookie('test-secret');
        expect(await run('/conferences', null)).toBeUndefined();
        expect(await run('/conferences?flags=cfb-conference-ladder:off', admin)).toBe('/404');
        expect(await run('/conferences?flags=cfb-conference-ladder:on', admin)).toBeUndefined();
        expect(await run('/teams', null)).toBeUndefined();
    });

    test('a college header entry when on (public, so for an anonymous viewer); none for the NFL or when off', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const render = (locals: object) => container.renderToString(Header, { locals: locals as App.Locals });
        const on = { flagOverrides: { 'cfb-conference-ladder': true } };
        expect(await render({ league: 'cfb', ...on })).toContain('<a class="dropdown-item" href="/conferences" id="nav-conference-ladder">Conferences</a>');
        expect(await render({ league: 'nfl', ...on })).not.toContain('/conferences');
        expect(await render({ league: 'cfb' })).toContain('<a class="dropdown-item" href="/conferences" id="nav-conference-ladder">Conferences</a>');
        expect(await render({ league: 'cfb', flagOverrides: { 'cfb-conference-ladder': false } })).not.toContain('/conferences');
    });
});
