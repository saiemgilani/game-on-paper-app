// ACC-2026-0374 ('bball-scatter-conference-medians') and ACC-2026-0383 ('bball-scatter-full-logos'): the college team
// view of one conference, on the real 2025-26 rows of collegeImpactScatter.test.ts (every team_strength row, the SEC's
// conference rows). The Data API read is mocked at retrieveRowsFrom, so the route's own team points and filter run.
import '../helpers/basketballPreview';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { describe, expect, test, vi } from 'vitest';
import { conferenceNames, conferences, coverage, readFix, seasonPlayers } from './dashboardFixtures';
import { withoutRoot } from '../helpers/astroRoot';

const FIX = readFix<{ team_strength: Record<string, unknown>[] }>('college_impact_2026_sec.json.gz');
vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    retrieveRowsFrom: async (_source: unknown, table: string, q: Record<string, string>) => {
        if (table !== 'team_strength') throw new Error(`unexpected read ${table}`);
        const cols = q.select?.split(',');
        return FIX.team_strength.map((r) => (cols ? Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])) : r));
    },
}));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async (s: number) => seasonPlayers(s as 2026),
    retrieveCoverageRows: async () => coverage(),
    retrieveConferenceRows: async (s: number) => ({ teams: conferences(s as 2026), groups: conferenceNames(s as 2026) }),
}));

import { darkLogo, describeScatter, fmtMetric, logosUncrowded, scatterLayout } from '../../src/nba/charts/scatterChart';
import { AXIS_METRICS, median, metricMedians, pointValue, smallHeadshot, TEAM_METRICS, type ScatterPoint } from '../../src/nba/scatterMetrics';
import { prepareBasketballScatter, type BasketballScatterParams } from '../../src/routes/basketball/scatter';
import { FLAGS } from '../../src/utils/features';

const VIEWS = { 'bball-college-impact-scatter': true };
const MEDIANS = { ...VIEWS, 'bball-scatter-conference-medians': true };
const LOGOS = { ...VIEWS, 'bball-scatter-full-logos': true };
const OFF = { ...VIEWS, 'bball-scatter-conference-medians': false, 'bball-scatter-full-logos': false };

function fakeAstro(path: string, flagOverrides: Record<string, boolean>) {
    const cache: unknown[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
async function prep(path: string, flags: Record<string, boolean>) {
    const r = await prepareBasketballScatter(fakeAstro(path, flags).astro, 'mbb');
    if ('unavailable' in r) throw new Error('unexpected unavailable');
    return r as BasketballScatterParams;
}
const container = loadRenderers([svelteRenderer()]).then((renderers) => AstroContainer.create({ renderers }));
async function render(path: string, flags: Record<string, boolean>) {
    const { default: Route } = await import('../../src/components/routes/NbaScatterRoute.astro');
    const data = await prepareBasketballScatter(fakeAstro(path, flags).astro, 'mbb');
    return (await container).renderToString(Route, { props: { data }, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'mbb', flagOverrides: flags } as App.Locals });
}

test('two preview flags, never on', () => {
    expect(FLAGS['bball-scatter-conference-medians']).toBe('preview');
    expect(FLAGS['bball-scatter-full-logos']).toBe('preview');
});

describe('ACC-2026-0374: conference or D-I medians', () => {
    test('flag off: the view carries no medians, even with ?medians=di', async () => {
        expect((await prep('/mbb/scatter?season=2026&conference=sec&view=teams&medians=di', OFF)).view).toEqual({ kind: 'teams', failed: false });
    });

    test('one conference: its own medians by default; ?medians=di: each metric\'s median over every rated D-I team', async () => {
        const conf = await prep('/mbb/scatter?season=2026&conference=sec&view=teams', MEDIANS);
        expect(conf.view).toEqual({ kind: 'teams', failed: false, medians: { national: false } });
        const di = await prep('/mbb/scatter?season=2026&conference=sec&view=teams&medians=di', MEDIANS);
        // the same SEC points either way: only the crosshair moves
        expect(di.points).toEqual(conf.points);
        const all = await prep('/mbb/scatter?season=2026&conference=all&view=teams', MEDIANS);
        expect(all.points.length).toBeGreaterThan(300);
        const values = di.view!.medians!.values!;
        expect(Object.keys(values).sort()).toEqual([...TEAM_METRICS].sort());
        for (const m of TEAM_METRICS) {
            const vs = all.points.map((p) => pointValue(p, m)).filter((v): v is number => v !== null);
            expect(values[m]).toBe(median(vs));
        }
        // the SEC's adjusted offense sits above D-I's: the two crosshairs differ
        const sec = scatterLayout(conf.points, 'adjOffRtg', 'adjDefRtg');
        const national = scatterLayout(di.points, 'adjOffRtg', 'adjDefRtg', values);
        expect(national.medianX).toBe(values.adjOffRtg);
        expect(national.medianX!).toBeLessThan(sec.medianX!);
        expect(national.visible).toEqual(sec.visible);
    });

    test('All D-I has nothing to compare against: no medians select, whatever the URL says', async () => {
        expect((await prep('/mbb/scatter?season=2026&conference=all&view=teams&medians=di', MEDIANS)).view).toEqual({ kind: 'teams', failed: false });
        // the player view is not in scope
        expect((await prep('/mbb/scatter?season=2026&conference=sec&medians=di', MEDIANS)).view?.medians).toBeUndefined();
    });

    test('scatterLayout: a fixed median wins for its metric; a metric left out (or null) keeps the points\' own', () => {
        // adjOffRtg 1..5, adjDefRtg 10..50 in their own slots of `v`
        const ps = [1, 2, 3, 4, 5].map((i): ScatterPoint => {
            const v = Array<number | null>(AXIS_METRICS.length).fill(null);
            v[AXIS_METRICS.indexOf('adjOffRtg')] = i;
            v[AXIS_METRICS.indexOf('adjDefRtg')] = 10 * i;
            return { person_id: i, name: `T${i}`, team_id: i, team: 'T', color: '#000', nets: false, headshot: null, v };
        });
        expect(scatterLayout(ps, 'adjOffRtg', 'adjDefRtg')).toMatchObject({ medianX: 3, medianY: 30 });
        expect(scatterLayout(ps, 'adjOffRtg', 'adjDefRtg', { adjOffRtg: 99 })).toMatchObject({ medianX: 99, medianY: 30 });
        expect(scatterLayout(ps, 'adjOffRtg', 'adjDefRtg', { adjOffRtg: null })).toMatchObject({ medianX: 3, medianY: 30 });
        expect(metricMedians(ps, ['adjOffRtg', 'adjDefRtg', 'pace'])).toEqual({ adjOffRtg: 3, adjDefRtg: 30, pace: null });
    });

    test('render: the select under its flag, the D-I choice kept by the conference form and the season links; the chart and footnote say D-I', async () => {
        const html = await render('/mbb/scatter?season=2026&conference=sec&view=teams&medians=di', MEDIANS);
        expect(html).toContain('data-flag="bball-scatter-conference-medians"');
        expect(html).toMatch(/<option value=""[^>]*>SEC medians<\/option>/);
        expect(html).toMatch(/<option value="di" selected[^>]*>D-I medians<\/option>/);
        expect(html).toMatch(/<input type="hidden" name="medians" value="di"/);
        expect(html).toMatch(/medians=di/);
        expect(html).toContain('dashed lines are the D-I medians.');
        const di = await prep('/mbb/scatter?season=2026&conference=sec&view=teams&medians=di', MEDIANS);
        const values = di.view!.medians!.values!;
        expect(html).toContain(`medians ${fmtMetric('adjOffRtg', values.adjOffRtg!)} and ${fmtMetric('adjDefRtg', values.adjDefRtg!)}.`);
        expect(describeScatter(di.points, 'adjOffRtg', 'adjDefRtg', null, 40, 'teams', values)).toContain(`medians ${fmtMetric('adjOffRtg', values.adjOffRtg!)}`);
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
        const conf = await render('/mbb/scatter?season=2026&conference=sec&view=teams', MEDIANS);
        expect(conf).toMatch(/<option value="" selected[^>]*>SEC medians<\/option>/);
        expect(conf).toContain('dashed lines are the SEC medians.');
        expect(conf).not.toMatch(/name="medians" value="di"/);
    });

    test('render, flag off: no select and the footnote is the league medians', async () => {
        const html = await render('/mbb/scatter?season=2026&conference=sec&view=teams&medians=di', OFF);
        expect(html).not.toContain('nba-medians');
        expect(html).not.toContain('bball-scatter-conference-medians');
        expect(html).toContain('dashed lines are the league medians.');
    });
});

describe('ACC-2026-0383: whole logos while uncrowded', () => {
    test('the crowding rule: logos cover at most a fifth of the plot; a conference fits a phone, All D-I fits nowhere', () => {
        expect(logosUncrowded(18, 390)).toBe(true); // the largest conference
        expect(logosUncrowded(28, 390)).toBe(true);
        expect(logosUncrowded(29, 390)).toBe(false);
        expect(logosUncrowded(107, 1280)).toBe(true);
        expect(logosUncrowded(108, 1280)).toBe(false);
        expect(logosUncrowded(360, 1280)).toBe(false);
        expect(logosUncrowded(360, 4000)).toBe(false);
    });

    test('dark mode swaps a college logo for its 500-dark file; the logo is fetched square', () => {
        expect(darkLogo('https://a.espncdn.com/i/teamlogos/ncaa/500/150.png')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500-dark/150.png');
        expect(darkLogo('https://a.espncdn.com/i/headshots/mens-college-basketball/players/full/1.png')).toBe('https://a.espncdn.com/i/headshots/mens-college-basketball/players/full/1.png');
        expect(smallHeadshot('https://a.espncdn.com/i/teamlogos/ncaa/500/150.png', 96, 96)).toBe('https://a.espncdn.com/combiner/i?img=%2Fi%2Fteamlogos%2Fncaa%2F500%2F150.png&w=96&h=96');
        expect(smallHeadshot('/i/x.png')).toBe('https://a.espncdn.com/combiner/i?img=%2Fi%2Fx.png&w=96&h=70');
    });

    test('render: the team view marks the chart under its flag; the player view and the flag off do not', async () => {
        expect(await render('/mbb/scatter?season=2026&conference=sec&view=teams', LOGOS)).toContain('data-flag="bball-scatter-full-logos"');
        expect(await render('/mbb/scatter?season=2026&conference=sec', LOGOS)).not.toContain('bball-scatter-full-logos');
        expect(await render('/mbb/scatter?season=2026&conference=sec&view=teams', OFF)).not.toContain('bball-scatter-full-logos');
    });

    test('metricMedians is the per-metric median over the points that have it', () => {
        expect(TEAM_METRICS.every((m) => m in metricMedians([], TEAM_METRICS))).toBe(true);
        expect(metricMedians([], ['adjOffRtg'])).toEqual({ adjOffRtg: null });
    });
});
