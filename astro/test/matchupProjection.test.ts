// The team compare page's projection of any two teams ('bball-matchup-projection', ACC-2026-0504), against the producer's own rows:
// every NBA game from March 15, 2025 and every men's college game from March 1 (fixtures/README.md: matchup-priors-2025.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/matchup-priors-2025.json.gz', import.meta.url))).toString());
const ROWS = Object.fromEntries(['nba', 'mbb'].map((lg) => [lg, raw[lg].rows.map((r: unknown[]) => Object.fromEntries(raw[lg].columns.map((c: string, i: number) => [c, r[i]])))])) as Record<string, any[]>;
const RATES = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-compare-2026.json.gz', import.meta.url))).toString());

const from = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../src/resources/sdv', () => ({
    retrieveRows: async (league: string, _t: string, q: Record<string, string>) => RATES[league].rates.filter((r: any) => String(r.team_id) === q.team_id),
    retrieveRowsFrom: (...a: unknown[]) => from.fn(...a),
}));
import MatchupProjection from '../src/components/nba/MatchupProjection.astro';
import { prepareTeamCompare } from '../src/routes/basketball/teamCompare';
import { matchupModel, parseVenue, projectMatchup, sideRating } from '../src/utils/matchupProjection';
import { keyedRequest } from '../src/utils/cacheKey';
import { bballOnly } from './helpers/flags';

describe("the producer's numbers, from its ratings", () => {
    test('an invalid game or blank rating cannot displace the newest valid team rating', () => {
        const row = ROWS.nba[0], id = row.home_team_id;
        for (const changed of [{ away_team_id: id }, { game_date: '2025-02-29' }, { wp_prior_home_rating: false }]) {
            expect(sideRating([{ ...row, ...changed }], id, true)).toBeNull();
        }
    });
    test('invalid tempo, deviation or venue falls back to the next valid professional prior', () => {
        const row = ROWS.nba[0];
        for (const patch of [{ wp_prior_poss: 0 }, { wp_prior_margin_sd: -1 }, { wp_prior_hfa: ' ' }, { neutral_site: null }]) {
            const bad = { ...row, game_date: '2025-03-16', ...patch };
            expect(matchupModel([bad], true)).toBeNull();
            expect(matchupModel([bad, row], true)).toEqual(matchupModel([row], true));
        }
    });
    test('college margins cannot imply negative variance or reversed team strength', () => {
        const row = ROWS.mbb.find(r => matchupModel([r], false))!;
        expect(row).toBeDefined();
        expect(matchupModel([{ ...row, rated_home_prob: 1 - row.rated_home_prob }], false)).toBeNull();
        expect(matchupModel([{ ...row, home_rating: row.away_rating, away_rating: row.home_rating }], false)).toBeNull();
    });
    test.each([['nba', true, 'wp_prior_', 'wp_prior_exp_home_margin', 'wp_prior_home_prob'], ['mbb', false, '', 'exp_home_margin', 'rated_home_prob']] as const)('%s: every game in the fixture, margin and chance', (lg, pro, p, margin, prob) => {
        // the pros' possessions and home court move by the day, so each row is its own model; college's two are the season's
        const season = matchupModel(ROWS[lg], pro)!;
        let checked = 0;
        for (const r of ROWS[lg]) {
            if (r[margin] == null) continue;
            const model = pro ? { scale: r.wp_prior_poss / 100, hfa: season.hfa, sd: r.wp_prior_margin_sd } : season;
            if (pro && !r.neutral_site) model.hfa = r.wp_prior_hfa;
            const g = projectMatchup({ rating: r[`${p}home_rating`], rank: null }, { rating: r[`${p}away_rating`], rank: null }, model, r.neutral_site ? 'neutral' : 'home');
            expect(g.margin).toBeCloseTo(r[margin], 6);
            expect(g.winProb).toBeCloseTo(r[prob], 4);
            checked++;
        }
        expect(checked).toBeGreaterThan(200);
    });
    test('the other home and the neutral floor differ by the home court alone, and the sides mirror', () => {
        const a = { rating: 6, rank: 3 }, b = { rating: 1, rank: 14 }, m = { scale: 1, hfa: 2, sd: 13 };
        const [home, neutral, away] = (['home', 'neutral', 'away'] as const).map((v) => projectMatchup(a, b, m, v));
        expect([home.margin, neutral.margin, away.margin]).toEqual([7, 5, 3]);
        const back = projectMatchup(b, a, m, 'away');
        expect(back.margin).toBe(-home.margin);
        expect(back.winProb).toBeCloseTo(1 - home.winProb, 6);
        expect([back.low, back.high]).toEqual([-home.high, -home.low]);
    });
});

describe('the reads and the page', () => {
    // the Nets and the Celtics (stats ids), ESPN 17 and 2
    const IDS = '1610612751,1610612738';
    const api = (lg: string) => async (_s: unknown, table: string, q: Record<string, string>) => {
        if (table !== 'rated_priors') throw new Error(`unexpected read ${table}`);
        const rows = ROWS[lg].filter((r) => (['home_team_id', 'away_team_id'] as const).every((k) => !q[k] || String(r[k]) === q[k]) && (!q.neutral_site || String(r.neutral_site) === q.neutral_site));
        return rows.reverse().slice(0, Number(q.limit));
    };
    const prep = async (query: string, ...flags: string[]) => {
        const cache: unknown[] = [];
        const r = await prepareTeamCompare({ locals: { preview: true, flagOverrides: bballOnly('bball-team-compare', ...flags) }, url: new URL(`https://gameonpaper.com/nba/teams/compare${query}`), params: {},
            response: { headers: new Headers() }, cache: { set: (v: unknown) => cache.push(v) } } as any, 'nba');
        if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r));
        return { r, cache };
    };
    beforeEach(() => { from.fn.mockReset(); });
    test('off, or not exactly two teams: no read', async () => {
        expect('projection' in (await prep(`?ids=${IDS}&season=2026`)).r).toBe(false);
        expect('projection' in (await prep('?ids=1610612751&season=2026', 'bball-matchup-projection')).r).toBe(false);
        expect(from.fn).not.toHaveBeenCalled();
    });
    test("on: five small reads by ESPN id, each team's newest rating", async () => {
        from.fn.mockImplementation(api('nba'));
        const { r } = await prep(`?ids=${IDS}&season=2026`, 'bball-matchup-projection');
        expect(from.fn.mock.calls.map((c) => [c[2].home_team_id, c[2].away_team_id, c[2].neutral_site, c[2].order])).toEqual([[undefined, undefined, 'false', '-game_date'], ['17', undefined, undefined, '-game_date'], [undefined, '17', undefined, '-game_date'], ['2', undefined, undefined, '-game_date'], [undefined, '2', undefined, '-game_date']]);
        const p = r.projection as any;
        expect(p.first).toEqual(sideRating(ROWS.nba, 17, true));
        expect(p.second).toEqual(sideRating(ROWS.nba, 2, true));
        expect(p.game.margin).toBeLessThan(0); // Boston, the better team, even in Brooklyn
        expect((await prep(`?ids=${IDS}&season=2026&venue=away`, 'bball-matchup-projection')).r).toMatchObject({ projection: { game: { venue: 'away' } } });
    });
    test('no ratings that season is said; a failed read is null and the page is not cached', async () => {
        from.fn.mockResolvedValue([]);
        expect((await prep(`?ids=${IDS}&season=2026`, 'bball-matchup-projection')).r.projection).toBe('none');
        from.fn.mockRejectedValue(new Error('503'));
        const failed = await prep(`?ids=${IDS}&season=2026`, 'bball-matchup-projection');
        expect([failed.r.projection, failed.cache.at(-1)]).toEqual([null, false]);
    });
    test('?venue= is whitelisted and part of the cache key', () => {
        expect(['away', 'neutral', 'home', 'x', null].map(parseVenue)).toEqual(['away', 'neutral', 'home', 'home', 'home']);
        expect(new URL(keyedRequest(new Request('https://gameonpaper.com/nba/teams/compare?ids=1,2&venue=neutral')).url).search).toBe('?ids=1%2C2&venue=neutral');
    });
    test('the section names the side of every number and links the other venues', async () => {
        const container = await AstroContainer.create();
        const [first, second] = [{ tricode: 'BKN' }, { tricode: 'BOS' }];
        const data = { first: { rating: -7.7, rank: 27 }, second: { rating: 9.2, rank: 2 }, game: projectMatchup({ rating: -7.7, rank: 27 }, { rating: 9.2, rank: 2 }, { scale: 1, hfa: 1.9, sd: 13.3 }, 'home') };
        const html = await container.renderToString(MatchupProjection, { props: { data, teams: [first, second], label: '2025-26', href: '/nba/teams/compare?ids=1,2' }, locals: { league: 'nba' } as any });
        const step = (k: string) => html.split(`data-step="${k}"`)[1].split('</tr>')[0].split('<td')[1].replace(/^[^>]*>|<[^>]+>/g, '').trim();
        expect(['ratings', 'court', 'margin', 'win', 'range'].map(step)).toEqual(['BOS by 16.9', 'BKN by 1.9', 'BOS by 15.0', 'BOS 87.0%', 'BOS by 32.0 to BKN by 2.0']);
        // each venue is a page load: it lands back at the projection, which sits below the cards
        expect([...html.matchAll(/href="(\/nba\/teams\/compare[^"]*)"/g)].map((m) => m[1])).toEqual(['/nba/teams/compare?ids=1,2#matchup-projection', '/nba/teams/compare?ids=1,2&amp;venue=neutral#matchup-projection', '/nba/teams/compare?ids=1,2&amp;venue=away#matchup-projection']);
    });
});
