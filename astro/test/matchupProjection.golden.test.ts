import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import ratings from './fixtures/cfb-ratings-2024-2025.json';
import { blendedPaces, calculatePredictedPointMargin, calculatePredictedTotal, type SDVCfbRating } from '../src/resources/sdv';

// CFBE-2 ('cfb-matchup-builder-v2'): the projected score on five real 2025 games, from the full-season 2025 and 2024
// cfb.ratings rows in fixtures/cfb-ratings-2024-2025.json. The expected numbers were computed apart from this code,
// by a standalone script over the same fixture with sdv-py's formulas (predict_margin, predict_total and
// cfb_predict_games' pace blend). Full-season ratings include the game itself, so these are not a holdout check.
const BY_SEASON: Record<number, SDVCfbRating[]> = { 2024: ratings['2024'], 2025: ratings['2025'] };
const row = (id: number) => ratings['2025'].find((r) => r.team_id === id)!;

// [home, away, neutral, margin (home), total, plays a side, home points, away points, actual]
const GAMES: [number, number, boolean, number, number, number, number, number, string][] = [
    [194, 251, false, 12.5582, 49.5653, 61.1627, 31.0617, 18.5035, 'Texas at Ohio State, week 1: 7-14'],
    [130, 194, false, -10.7115, 49.5609, 58.4957, 19.4247, 30.1362, 'Ohio State at Michigan, week 14: 27-9'],
    [2390, 87, false, -4.3905, 52.1228, 62.1867, 23.8661, 28.2566, 'Notre Dame at Miami, week 1: 24-27'],
    [61, 333, false, 4.5909, 54.2477, 66.9266, 29.4193, 24.8284, 'Alabama at Georgia, week 5: 24-21'],
    [333, 61, true, -1.8284, 54.2477, 66.9266, 26.2097, 28.0381, 'SEC Championship, neutral: Georgia 28-7'],
];

describe('projected score, golden on real 2025 games', () => {
    for (const [home, away, neutral, margin, total, plays, homePts, awayPts, label] of GAMES) {
        test(label, () => {
            const m = calculatePredictedPointMargin(row(away).adj_net, row(home).adj_net, neutral)!;
            const t = calculatePredictedTotal({ teamId: home, season: 2025 }, { teamId: String(away), season: 2025 }, BY_SEASON)!;
            expect(m).toBeCloseTo(margin, 3);
            expect(t.total).toBeCloseTo(total, 3);
            expect(t.plays).toBeCloseTo(plays, 3);
            expect((t.total + m) / 2).toBeCloseTo(homePts, 3);
            expect((t.total - m) / 2).toBeCloseTo(awayPts, 3);
            expect([t.homeGames, t.awayGames]).toEqual([row(home).games, row(away).games]);
        });
    }

    test('pace: shrunk toward the previous season by games / (games + 6), raw without one; no rating, no total', () => {
        const paces = blendedPaces(ratings['2025'], ratings['2024']);
        const osu = row(194), prior = ratings['2024'].find((r) => r.team_id === 194)!;
        expect(paces.get('194')).toBeCloseTo((13 / 19) * osu.off_pace + (6 / 19) * prior.off_pace, 9);
        const newcomer = ratings['2025'].find((r) => !ratings['2024'].some((p) => p.team_id === r.team_id))!;
        expect(paces.get(String(newcomer.team_id))).toBe(newcomer.off_pace);
        expect(calculatePredictedTotal({ teamId: 194, season: 2025 }, { teamId: 999999, season: 2025 }, BY_SEASON)).toBeNull();
        expect(calculatePredictedTotal({ teamId: 194, season: 2026 }, { teamId: 251, season: 2025 }, BY_SEASON)).toBeNull();
    });
});

// The page with the flag on: every Data API read mocked from the same fixture (team_summaries' net_adj_epa is
// cfb.ratings' adj_net for these team-seasons, so the summaries are built from the ratings rows).
const NAMES: Record<number, string> = { 194: 'Ohio State', 251: 'Texas', 130: 'Michigan', 2390: 'Miami', 87: 'Notre Dame', 61: 'Georgia', 333: 'Alabama' };
const reads = vi.hoisted(() => ({ ratings: [] as number[], fail: false }));
vi.mock('../src/resources/sdv', async (orig) => {
    const fx = (await import('./fixtures/cfb-ratings-2024-2025.json')).default as Record<string, any[]>;
    return {
        ...(await orig<typeof import('../src/resources/sdv')>()),
        retrieveTeamSummaries: async ({ team_id, season }: { team_id: string | number, season: number }) => fx[String(season)]
            .filter((r) => String(r.team_id) === String(team_id))
            .map((r) => ({ team_id: r.team_id, season, pos_team: NAMES[r.team_id], fbs_class: 'fbs', net_adj_epa: r.adj_net })),
        retrieveCfbRatings: async (season: number) => (reads.ratings.push(season), reads.fail ? null : fx[String(season)] ?? []),
        retrieveTeamSeasonInformation: async () => null,
        retrieveMatchupHistory: async () => [],
        retrieveFpiWeekly: async () => [], // 'pregame-models': another preview flag's reads
        retrieveRecruitingProjection: async () => [],
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
const render = async (homeTeamId: string, awayTeamId: string, site: string, flagOverrides: Record<string, boolean> = {}) => {
    const { default: MatchupRoute } = await import('../src/components/routes/MatchupRoute.astro');
    const { readMatchupRatings } = await import('../src/routes/matchup');
    return container.renderToString(MatchupRoute, {
        // the page's route step reads the ratings (routes/matchup.ts), only with the flag on
        props: { league: 'cfb', awaySeason: '2025', awayTeamId, homeSeason: '2025', homeTeamId, site,
            ...(flagOverrides['cfb-matchup-builder-v2'] === false ? {} : { ratings: await readMatchupRatings({ homeSeason: '2025', awaySeason: '2025' }) }) },
        request: new Request('https://gameonpaper.com/game/matchup'),
        locals: { league: 'cfb', preview: true, flagOverrides } as any,
    });
};

describe("Matchup Builder with 'cfb-matchup-builder-v2' on", () => {
    test('Ohio State hosting Texas: home field, the score, the plays, the games and the caption', async () => {
        reads.ratings.length = 0;
        const html = await render('194', '251', 'home');
        expect(html).toContain('data-flag="cfb-matchup-builder-v2"');
        expect(html).toContain('by 12.6 pts (76.8%) at 2025 Ohio State');
        expect(html).toContain('Projected score: 2025 Texas 18.5, 2025 Ohio State 31.1');
        expect(html).toContain('Total 49.6 pts, about 61 plays a side');
        expect(html).toContain('Based on 13 games (2025 Texas) and 13 games (2025 Ohio State). Full-season numbers');
        expect(html).toContain('Method: the margin is 40.37 points per unit of Net Adj EPA/Play between the teams, plus 2.76 for the host');
        // the selector: three links, the current one marked, neutral without a site parameter
        expect(html).toMatch(/<a href="\/game\/matchup\?awaySeason=2025&amp;awayTeamId=251&amp;homeSeason=2025&amp;homeTeamId=194"[^>]*>Neutral site<\/a>/);
        expect(html).toMatch(/href="\/game\/matchup\?[^"]*site=home"[^>]*aria-current="true"[^>]*>At Ohio State<\/a>/);
        expect(html).toMatch(/href="\/game\/matchup\?[^"]*site=away"[^>]*>At Texas<\/a>/);
        expect(reads.ratings.sort()).toEqual([2024, 2025]);
    }, 60_000);

    test('the away side hosting: Georgia (away) at home over Alabama, the same model with the sides swapped', async () => {
        const html = await render('333', '61', 'away');
        expect(html).toContain('by 4.6 pts (60.6%) at 2025 Georgia');
        expect(html).toContain('Projected score: 2025 Georgia 29.4, 2025 Alabama 24.8');
        // the game counts differ (13 and 14), so a swapped pair in the caption would show
        expect(html).toContain('Based on 13 games (2025 Georgia) and 14 games (2025 Alabama).');
    }, 60_000);

    test('a non-numeric season: no ratings read, and the page is not turned no-store', async () => {
        reads.fail = true; // a read would come back null and turn the page no-store
        try {
            const { prepareMatchup } = await import('../src/routes/matchup');
            const cache: unknown[] = [];
            const astro = { locals: { preview: true }, url: new URL('https://gameonpaper.com/game/matchup?awaySeason=2025&awayTeamId=251&homeSeason=abc&homeTeamId=194'),
                cache: { set: (c: unknown) => cache.push(c) }, response: { headers: new Headers() } };
            const r = await prepareMatchup(astro as any, 'cfb') as any;
            expect(r.ratings).toBeUndefined();
            expect(cache).not.toContain(false);
            expect(astro.response.headers.get('Cache-Control')).not.toBe('no-store');
        } finally {
            reads.fail = false;
        }
    }, 60_000);

    test('a failed or cut-short ratings read: the route keeps the page out of the cache and the score is unavailable', async () => {
        reads.fail = true;
        try {
            const { prepareMatchup } = await import('../src/routes/matchup');
            const cache: unknown[] = [];
            const astro = { locals: { preview: true }, url: new URL('https://gameonpaper.com/game/matchup?awaySeason=2025&awayTeamId=251&homeSeason=2025&homeTeamId=194&site=home'),
                cache: { set: (c: unknown) => cache.push(c) }, response: { headers: new Headers() } };
            const r = await prepareMatchup(astro as any, 'cfb') as any;
            expect(r.ratings).toBeNull();
            expect(cache.at(-1)).toBe(false);
            expect(astro.response.headers.get('Cache-Control')).toBe('no-store');
            const html = await render('194', '251', 'home');
            expect(html).toContain('The projected score is unavailable right now.');
            expect(html).not.toContain('Projected score:');
            expect(html).toContain('by 12.6 pts (76.8%) at 2025 Ohio State');
        } finally {
            reads.fail = false;
        }
    }, 60_000);

    test('neutral site (the SEC Championship): no home field', async () => {
        const html = await render('333', '61', 'neutral');
        expect(html).toContain('by 1.8 pts (54.2%) at a neutral site');
        expect(html).toContain('Projected score: 2025 Georgia 28.0, 2025 Alabama 26.2');
        expect(html).toContain('Total 54.2 pts, about 67 plays a side');
    }, 60_000);

    test('override off: no block, the neutral line, and no ratings read', async () => {
        reads.ratings.length = 0;
        const html = await render('194', '251', 'home', { 'cfb-matchup-builder-v2': false });
        expect(html).not.toContain('data-flag="cfb-matchup-builder-v2"');
        expect(html).not.toContain('Projected score');
        expect(html).toContain('at a neutral site');
        expect(reads.ratings).toEqual([]);
    }, 60_000);
});
