import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { bestSeasons, coachEras, conferenceSpans, seasonsWithoutCoach } from '../src/utils/teamHub';

// 'team-hub' (S12): the team profile's Best Seasons, Head Coaches and Conference History tables.
// Fixtures: real Data API rows (test/fixtures/README.md) -- Texas A&M (245, Big 12 -> SEC in 2012),
// Kansas State (2306, Bill Snyder leaves after 2005 and returns in 2009), Kansas City (12, two head
// coaches in 2011; net adj EPA rank 1 in both 2018 and 2022).
const CFB = JSON.parse(readFileSync(new URL('./fixtures/team-hub-cfb.json', import.meta.url)).toString());
const NFL = JSON.parse(readFileSync(new URL('./fixtures/team-hub-nfl.json', import.meta.url)).toString());
const fixtureFor = (league: string) => (league === 'nfl' ? NFL : CFB);
const METRICS = ['net_adj_epa', 'EPAplay_margin', 'adj_off_epa', 'EPAplay_off', 'adj_def_epa', 'EPAplay_def'];

const net = vi.hoisted(() => ({ seen: [] as string[], signals: [] as unknown[], timeout: false, status: 200 }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        net.seen.push(String(url));
        net.signals.push(init?.signal);
        if (net.timeout) throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
        const u = new URL(String(url));
        const league = u.pathname.split('/')[2];
        const rows = fixtureFor(league).coach_tendencies[u.searchParams.get('pos_team_id') ?? ''] ?? [];
        if (net.status !== 200 && u.pathname.endsWith('/coach_tendencies')) return new Response('unavailable', { status: net.status });
        return new Response(JSON.stringify({ count: rows.length, data: rows }), { status: 200 });
    },
}));
// the route's other reads; retrieveTeamCoachSeasons stays real (served by wrappedFetch above)
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSeasonPercentiles: async () => [],
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async ({ team_id, league }: { team_id: number; league: string }) => structuredClone(fixtureFor(league).team_summaries[String(team_id)] ?? []),
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Team', name: 'Name', color: '500000', alternateColor: 'ffffff' }),
}));

beforeEach(() => { net.seen.length = 0; net.signals.length = 0; net.timeout = false; });

describe('bestSeasons', () => {
    test('ties on rank go to the better value, not the most recent season', () => {
        const kc = NFL.team_summaries['12'];
        // Kansas City's off adj EPA is #1 in 2002, 2018, 2021 and 2022; 2018 carries the largest value (0.206)
        expect(kc.filter((r: any) => r.adj_off_epa_rank === 1).map((r: any) => r.season)).toEqual([2002, 2018, 2021, 2022]);
        const pick = (rows: any[], metric: string) => bestSeasons(rows, [metric])[0].row as any;
        expect(pick(kc, 'adj_off_epa').season).toBe(2018);
        // Kansas State's net adj EPA is #1 in 2012 (0.249) and 2022 (0.239): the stronger 2012, not the later 2022
        expect(pick(CFB.team_summaries['2306'], 'net_adj_epa').season).toBe(2012);
        // defensive EPA allowed: lower is better (Texas A&M adj def EPA #1 in 2010 at -0.199 and 2021 at -0.230)
        const am = CFB.team_summaries['245'].map((r: any) => (r.season === 2010 ? { ...r, adj_def_epa: -0.25 } : r));
        expect(pick(am, 'adj_def_epa').season).toBe(2010);
        expect(pick(CFB.team_summaries['245'], 'adj_def_epa').season).toBe(2021);
        // an equal value falls back to the most recent season
        const same = kc.map((r: any) => (r.adj_off_epa_rank === 1 ? { ...r, adj_off_epa: 0.2 } : r));
        expect(pick(same, 'adj_off_epa').season).toBe(2022);
    });

    test('the lowest-rank season per metric', () => {
        const best = bestSeasons(NFL.team_summaries['12'], METRICS);
        expect(best.map(b => b.metric)).toEqual(METRICS);
        // Kansas City: net adj EPA rank 1 in 2018 and in 2022
        expect(NFL.team_summaries['12'].filter((r: any) => r.net_adj_epa_rank === 1).map((r: any) => r.season)).toEqual([2018, 2022]);
        expect(best[0].row.season).toBe(2022);
        // every pick holds the minimum rank of its metric
        for (const { metric, row } of best) {
            expect((row as Record<string, unknown>)[`${metric}_rank`]).toBe(Math.min(...NFL.team_summaries['12'].map((r: any) => r[`${metric}_rank`])));
        }
        expect(bestSeasons(CFB.team_summaries['245'], ['net_adj_epa'])[0].row.season).toBe(2012);
    });

    test('a metric no row ranks is left out', () => {
        const rows = CFB.team_summaries['245'].map((r: any) => ({ ...r, EPAplay_off_rank: null }));
        expect(bestSeasons(rows, ['EPAplay_off', 'net_adj_epa']).map(b => b.metric)).toEqual(['net_adj_epa']);
        expect(bestSeasons([], METRICS)).toEqual([]);
    });
});

describe('coachEras', () => {
    const brief = (rows: any[]) => coachEras(rows).map(e => [e.coach, e.first_season, e.last_season, e.seasons]);

    test('a coach who returns after a gap gets two eras (Kansas State)', () => {
        expect(brief(CFB.coach_tendencies['2306'])).toEqual([
            ['Bill Snyder', 2004, 2005, 2], ['Ron Prince', 2006, 2008, 3], ['Bill Snyder', 2009, 2018, 10],
            ['Chris Klieman', 2019, 2025, 7], ['Collin Klein', 2026, 2026, 1],
        ]);
        expect(coachEras(CFB.coach_tendencies['2306'])[0].games).toBe(16);
    });

    test('a mid-season change keeps the season for both coaches (Kansas City 2011)', () => {
        expect(brief(NFL.coach_tendencies['12'])).toEqual([
            ['Dick Vermeil', 2002, 2005, 4], ['Herm Edwards', 2006, 2008, 3], ['Todd Haley', 2009, 2011, 3],
            ['Romeo Crennel', 2011, 2012, 2], ['Andy Reid', 2013, 2026, 14],
        ]);
    });

    test('a season the data lacks does not split an era (Texas A&M has no 2023 coach row)', () => {
        expect(CFB.coach_tendencies['245'].some((r: any) => r.season === 2023)).toBe(false);
        expect(brief(CFB.coach_tendencies['245']).slice(-2)).toEqual([['Jimbo Fisher', 2018, 2022, 5], ['Mike Elko', 2024, 2026, 3]]);
        // games are summed over the era
        const fisher = CFB.coach_tendencies['245'].filter((r: any) => r.coach === 'Jimbo Fisher');
        expect(coachEras(CFB.coach_tendencies['245']).find(e => e.coach === 'Jimbo Fisher')!.games).toBe(fisher.reduce((s: number, r: any) => s + r.games, 0));
    });
});

describe('seasonsWithoutCoach', () => {
    test('a season inside the coach span with no coach row (the 80% rule) is named; seasons outside are not', () => {
        expect(seasonsWithoutCoach(CFB.team_summaries['245'], CFB.coach_tendencies['245'])).toEqual([2023]);
        expect(seasonsWithoutCoach(CFB.team_summaries['2306'], CFB.coach_tendencies['2306'])).toEqual([]);
        // coach rows starting later than the summaries do not flag the earlier seasons
        expect(seasonsWithoutCoach(CFB.team_summaries['245'], CFB.coach_tendencies['245'].filter((r: any) => r.season >= 2012))).toEqual([2023]);
        expect(seasonsWithoutCoach(CFB.team_summaries['245'], [])).toEqual([]);
    });
});

describe('conferenceSpans', () => {
    test('each realignment starts a span (Texas A&M: Big 12 -> SEC)', () => {
        expect(conferenceSpans(CFB.team_summaries['245'])).toEqual([
            { conference: 'Big 12', first_season: 2004, last_season: 2011, seasons: 8 },
            { conference: 'SEC', first_season: 2012, last_season: 2026, seasons: 15 },
        ]);
        expect(conferenceSpans(CFB.team_summaries['2306'])).toEqual([{ conference: 'Big 12', first_season: 2004, last_season: 2026, seasons: 23 }]);
    });
});

describe('team profile route', () => {
    // on: the public viewer ('team-hub' is on); off: the admin flag-off override
    async function render(league: 'cfb' | 'nfl', id: string, on: boolean, previewAdmin = false) {
        const locals = (on ? {} : { flagOverrides: { 'team-hub': false } }) as App.Locals;
        if (previewAdmin) Object.assign(locals, { adminAuthed: true, preview: true });
        const { loadTeamProfile } = await import('../src/routes/teamProfile');
        const cache: unknown[] = [];
        const headers = new Headers();
        const data = await loadTeamProfile({ params: { id }, locals, cache: { set: (c: unknown) => cache.push(c) }, response: { headers } } as any, league);
        if ('notFound' in data) throw new Error('not found');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Route } = await import('../src/components/routes/TeamProfileRoute.astro');
        const url = previewAdmin ? `/preview${league === 'nfl' ? '/nfl' : ''}/team/${id}?admin_view=preview` : `/team/${id}`;
        const html = await container.renderToString(Route, { props: { ...data }, request: new Request('https://gameonpaper.com' + url), locals });
        return { data, html, cache, headers };
    }
    test.each([['nfl', '12', '/nfl'], ['cfb', '245', '']] as const)('the %s EPA link stays on preview when opened in another tab', async (league, id, prefix) => {
        const { html } = await render(league, id, true, true);
        expect(html).toContain(`href="/preview${prefix}/charts/team-epa?team=${id}&amp;admin_view=preview"`);
    });
    const coachReads = () => net.seen.filter(u => u.includes('/coach_tendencies'));
    const panel = (html: string, id: string) => html.match(new RegExp(`id="${id}-panel"[\\s\\S]*?</table>`))?.[0];

    test('flag on (cfb): three panels, one coach read for the team', async () => {
        const { html } = await render('cfb', '245', true);
        const [read] = coachReads();
        const q = new URL(read).searchParams;
        expect(new URL(read).pathname).toBe('/v1/cfb/coach_tendencies');
        expect([q.get('pos_team_id'), q.get('role'), q.get('limit')]).toEqual(['245', 'HC', '2000']);
        expect(q.get('select')!.split(',').sort()).toEqual(['coach', 'drives', 'games', 'plays', 'pos_team', 'pos_team_id', 'role', 'season']);

        const best = panel(html, 'best-seasons')!;
        expect(best.match(/<tr>/g)).toHaveLength(1 + METRICS.length);
        expect(best).toContain('href="/year/2012/team/245"');
        const coaches = panel(html, 'head-coaches')!;
        expect(coaches).toContain('<strong>Kevin Sumlin</strong>');
        expect(coaches).toContain('2018–2022 (5)');
        const conf = panel(html, 'conference-history')!;
        expect(conf).toContain('2004–2011 (8)');
        expect(conf).toContain('2012–2026 (15)');
        // tables only: the panels add no sentence
        for (const p of [best, coaches, conf]) expect(p).toMatch(/<p class="text-small text-muted"><\/p>/);
        // the captions say what "best" means and state the coaches' 80% rule, naming Texas A&M's 2023 (Fisher fired
        // mid-season), which has no era row
        expect(best).toMatch(/<caption[^>]*>Best is the season with the best national rank[^<]*Ties go to the better value\.<\/caption>/);
        expect(coaches).toMatch(/<caption[^>]*>A season counts for a head coach only when he led at least 80% of the team(&#39;|')s games\. Not listed \(a mid-season change\): 2023\.<\/caption>/);
    });

    test('flag on (nfl): Best Seasons and Head Coaches, no Conference History', async () => {
        const { html } = await render('nfl', '12', true);
        expect(new URL(coachReads()[0]).pathname).toBe('/v1/nfl/coach_tendencies');
        expect(panel(html, 'best-seasons')).toContain('href="/nfl/year/2022/team/12"');
        expect(panel(html, 'head-coaches')).toContain('2013–2026 (14)');
        // the 80% rule is CFB's: the NFL keeps both coaches of a split season (Kansas City 2011)
        expect(panel(html, 'head-coaches')).not.toContain('80%');
        expect(html).not.toContain('conference-history');
    });

    test('flag off (override): no coach read, no coachSeasons, no panels', async () => {
        for (const [league, id] of [['cfb', '245'], ['nfl', '12']] as const) {
            const { data, html } = await render(league, id, false);
            expect('coachSeasons' in data).toBe(false);
            for (const p of ['best-seasons', 'head-coaches', 'conference-history']) expect(html).not.toContain(`${p}-panel`);
        }
        expect(coachReads()).toEqual([]);
    });

    test('the coach read has a deadline; past it the page renders without Head Coaches, uncached', async () => {
        net.timeout = true;
        const put = vi.spyOn(env.SDV_API_CACHE, 'put');
        try {
            const { data, html, cache, headers } = await render('cfb', '2306', true);
            expect(coachReads()).toHaveLength(1);
            expect(net.signals[net.seen.findIndex(u => u.includes('/coach_tendencies'))]).toBeInstanceOf(AbortSignal);
            expect(html).not.toContain('head-coaches-panel');
            expect(html).toContain('best-seasons-panel');
            expect(html).toContain('conference-history-panel');
            // a failure, not "no coaches": nothing written to KV, and the degraded page is not cached
            expect((data as { coachSeasons?: unknown }).coachSeasons).toBeNull();
            expect(put).not.toHaveBeenCalled();
            expect(cache).toEqual([false]);
            expect(headers.get('Cache-Control')).toBe('no-store');
        } finally { put.mockRestore(); }
    });

    test('a non-2xx coach read is a failure too, not a team with no coaches', async () => {
        net.status = 503;
        try {
            const { data, html, headers } = await render('cfb', '2306', true);
            expect((data as { coachSeasons?: unknown }).coachSeasons).toBeNull();
            expect(html).not.toContain('head-coaches-panel');
            expect(headers.get('Cache-Control')).toBe('no-store');
        } finally { net.status = 200; }
    });

    test('no coach rows, no Head Coaches panel (and still cacheable)', async () => {
        const { html, cache, headers } = await render('cfb', '99999', true);
        expect(cache).toEqual([]);
        expect(headers.get('Cache-Control')).toBeNull();
        expect(html).not.toContain('head-coaches-panel');
        expect(html).not.toContain('best-seasons-panel');
    });
});
