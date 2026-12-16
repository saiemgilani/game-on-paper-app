// BB-G62 ('bball-two-for-one'): the team page's 2-for-1 card and the game page's play mark, on the released possession logs
// (fixtures/README.md, two-for-one.json.gz). The card's numbers are held to sportsdataverse-py's two_for_one_summary on the
// same possessions, team by team, and the marks to the flagged possessions of two real finals.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiSeasonPlayerRows } from './nba/rows';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Lg = 'nba' | 'wnba';
interface Summary { offense_team_id: number; n_went: number; n_held: number; go_rate: number; extra_rate_went: number; extra_rate_held: number; net_diff: number; net_diff_lo: number; net_diff_hi: number }
interface Capture { season: SeasonChoiceRow[]; oracle: { teams: Summary[]; league: Omit<Summary, 'offense_team_id'> }; game: { espn_game_id: string; crosswalk: Record<string, string>; rows: GameFlaggedRow[] } }
const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/two-for-one.json.gz', import.meta.url))).toString()) as Record<Lg, Capture>;
const NETS = 1610612751;
const STORM = 1611661328;

const api = vi.hoisted(() => ({ mode: 'ok' as 'ok' | 'down' | 'no-columns' | 'empty', calls: [] as [string, string, Record<string, string>][] }));
vi.mock('../src/resources/sdv', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    return {
        ...real,
        retrieveRowsFrom: async (source: { schema: string }, table: string, q: Record<string, string>) => {
            api.calls.push([source.schema, table, q]);
            const lg: Lg = source.schema.startsWith('wnba') ? 'wnba' : 'nba';
            if (table === 'schedule_crosswalk') return [FIX[lg].game.crosswalk];
            if (table !== 'possessions') throw new Error(`unmocked read ${table}`);
            if (api.mode === 'down') throw new Error('fetch failed');
            if (api.mode === 'no-columns') throw new real.SDVRequestError(400, table, "unknown select column(s) ['two_for_one']"); // the WNBA's table on 2026-12-15
            if (api.mode === 'empty') return [];
            return q.game_id ? FIX[lg].game.rows : FIX[lg].season;
        },
    };
});
const fix = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString());
const context = fix('nba/league_context.json');
const nbaShots = fix('nba/shots.json') as any[];
vi.mock('../src/resources/nbaShots', async (orig) => {
    const { seasonPlayers, leagueContext, seaShots } = await import('./wnba/dashboardFixtures');
    const lite = (s: any) => ({ game_id: s.game_id, x_legacy: s.x_legacy, y_legacy: s.y_legacy, shot_distance: s.shot_distance, shot_value: s.shot_value, shot_result: s.shot_result });
    return {
        ...(await orig<typeof import('../src/resources/nbaShots')>()),
        retrieveSeasonPlayerRows: async (_s: number, lg: string) => (lg === 'wnba' ? seasonPlayers(2026) : apiSeasonPlayerRows()),
        retrieveLeagueContextRows: async (_s: number, lg: string) => (lg === 'wnba' ? leagueContext(2026) : [
            ...context.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })),
            { season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 },
        ]),
        retrieveTeamShots: async (_s: number, teamId: number, lg: string) => (lg === 'wnba' ? seaShots(2026) : nbaShots.filter((s) => s.team_id === teamId).map(lite)),
    };
});
const schedule = vi.hoisted(() => ({ rows: null as any }));
vi.mock('../src/resources/nbaGames', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaGames')>()),
    retrieveNbaSchedule: async () => schedule.rows.schedule[0], retrieveNbaGameRows: async () => schedule.rows,
}));

import NbaPlaysTable from '../src/components/nba/game/NbaPlaysTable.astro';
import TeamTwoForOne from '../src/components/nba/TeamTwoForOne.astro';
import { fromDataApi, type NbaGame } from '../src/resources/nbaGame';
import { hasTwoForOne, retrieveTwoForOneGame, retrieveTwoForOneSeason, SEASON_LIMIT } from '../src/resources/twoForOne';
import { prepareBasketballGame } from '../src/routes/basketball/game';
import { prepareBasketballTeam } from '../src/routes/basketball/team';
import { FLAGS } from '../src/utils/features';
import { MIN_SAMPLE, twoForOneCard, wentTwoForOnePlays, type GameFlaggedRow, type SeasonChoiceRow } from '../src/utils/twoForOne';
import { bballOnly } from './helpers/flags';

const GAME = { nba: fix('nba/game_401766458_api.json'), wnba: fix('wnba/game_401736289_api.json') };
const teams = (lg: Lg) => ({ home: Number(FIX[lg].game.crosswalk[`${lg}_home_team_id`]), away: Number(FIX[lg].game.crosswalk[`${lg}_away_team_id`]) });
const flags = (on: boolean) => ({ ...bballOnly(), nba: true, wnba: true, 'game-story': false, 'bball-two-for-one': on });
function fakeAstro(path: string, id: string, on = true) {
    const cache: any[] = [];
    return { astro: { params: { id }, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides: flags(on) } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
const ok = <T extends object>(r: T) => { if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r)); return r as Exclude<T, { notFound: true } | { unavailable: true }>; };
const possessionReads = () => api.calls.filter(([, t]) => t === 'possessions');
const text = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const seconds = (clock: string) => clock.split(':').reduce((t, v) => t * 60 + Number(v), 0);
/** each row's key and its two cells */
const cells = (html: string) => Object.fromEntries([...html.matchAll(/<tr data-row="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [m[1], [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1]))]));

beforeAll(() => { vi.stubGlobal('fetch', () => { throw new Error('unmocked network read'); }); });
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => { api.mode = 'ok'; api.calls.length = 0; });

describe("the card's numbers are sdv-py's two_for_one_summary", () => {
    test.each(['nba', 'wnba'] as const)('%s 2026: every team and the league', (lg) => {
        const { season, oracle } = FIX[lg];
        expect(oracle.teams).toHaveLength(lg === 'nba' ? 30 : 15);
        for (const o of oracle.teams) {
            const card = twoForOneCard(season, o.offense_team_id)!;
            expect(card.teams).toBe(oracle.teams.length);
            for (const [line, want] of [[card.team, o], [card.league, oracle.league]] as const) {
                expect([line.went, line.held]).toEqual([want.n_went, want.n_held]);
                expect(line.goRate).toBeCloseTo(want.go_rate, 12);
                expect(line.extraWent).toBeCloseTo(want.extra_rate_went, 12);
                expect(line.extraHeld).toBeCloseTo(want.extra_rate_held, 12);
                expect(line.net).toBeCloseTo(want.net_diff, 12);
            }
        }
    });
    test('the range tracks the whole-game bootstrap: no team under 0.85 or over 1.45 of its width, the league within 10%', () => {
        for (const lg of ['nba', 'wnba'] as const) {
            const { season, oracle } = FIX[lg];
            const half = (o: { net_diff_lo: number; net_diff_hi: number }) => (o.net_diff_hi - o.net_diff_lo) / 2;
            for (const o of oracle.teams) {
                const r = twoForOneCard(season, o.offense_team_id)!.team.netMargin! / half(o);
                expect(r, `${lg} ${o.offense_team_id}`).toBeGreaterThan(0.85);
                expect(r, `${lg} ${o.offense_team_id}`).toBeLessThan(1.45);
            }
            expect(Math.abs(twoForOneCard(season, oracle.teams[0].offense_team_id)!.league.netMargin! / half(oracle.league) - 1)).toBeLessThan(0.1);
        }
    });
    test('a 4th quarter or overtime past a 10-point margin is left out, and so is one with no margin', () => {
        const late = FIX.nba.season.find((r) => r.period === 4 && r.margin_at_change === 10)!;
        const only = (r: Partial<SeasonChoiceRow>) => twoForOneCard([{ ...late, ...r }], late.offense_team_id);
        expect(only({})).not.toBeNull();
        expect(only({ margin_at_change: -11 })).toBeNull();
        expect(only({ margin_at_change: null })).toBeNull();
        expect(only({ margin_at_change: 30, period: 3 })).not.toBeNull();
    });
    test('no possession: no card; one choice only: no gap to show', () => {
        expect(twoForOneCard(FIX.nba.season, 1)).toBeNull();
        expect(twoForOneCard([], NETS)).toBeNull();
        const went = twoForOneCard(FIX.nba.season.filter((r) => r.two_for_one === 'went'), NETS)!.team;
        expect([went.goRate, went.extraHeld, went.net, went.netMargin]).toEqual([1, null, null, null]);
    });
});

describe('the reads', () => {
    test("the season: the league's regular-season went and held possessions, one read whatever the team", async () => {
        await retrieveTwoForOneSeason('nba', 2026);
        await retrieveTwoForOneSeason('wnba', 2026);
        const q = { season: '2026', two_for_one__ne: 'other', is_garbage_time: 'false', select: 'game_id,offense_team_id,period,two_for_one,change_clock,extra_possession,sequence_net,margin_at_change', limit: String(SEASON_LIMIT) };
        expect(api.calls).toEqual([['nba_stats', 'possessions', { ...q, game_id__like: '002%' }], ['wnba_stats', 'possessions', { ...q, game_id__like: '102%' }]]);
    });
    test('the pros only; a table without the columns is pending, any other failure throws', async () => {
        expect((['nba', 'wnba', 'mbb', 'wbb'] as const).filter(hasTwoForOne)).toEqual(['nba', 'wnba']);
        api.mode = 'no-columns';
        expect(await retrieveTwoForOneSeason('wnba', 2026)).toBe('pending');
        expect((await retrieveTwoForOneGame('wnba', 2025, '401736289')).rows).toEqual([]);
        api.mode = 'down';
        await expect(retrieveTwoForOneSeason('nba', 2026)).rejects.toThrow('fetch failed');
    });
});

describe('the team page', () => {
    const prep = (lg: Lg, id: number, on = true) => { const a = fakeAstro(`/${lg}/team/${id}?season=2026`, String(id), on); return { ...a, run: async () => ok(await prepareBasketballTeam(a.astro, lg)) }; };
    test("'bball-two-for-one' is a preview flag; off, no read and no key", async () => {
        expect(FLAGS['bball-two-for-one']).toBe('preview');
        expect('twoForOne' in (await prep('nba', NETS, false).run())).toBe(false);
        expect(possessionReads()).toEqual([]);
    });
    test('on: the card, and the page caches as usual', async () => {
        for (const [lg, id] of [['nba', NETS], ['wnba', STORM]] as const) {
            const p = prep(lg, id);
            expect((await p.run()).twoForOne?.team.went).toBe(FIX[lg].oracle.teams.find((t) => t.offense_team_id === id)!.n_went);
            expect(p.cache).not.toContain(false);
        }
    });
    test('not loaded (no columns, or a season without them): no key, cached as usual; a failed read: null, not cached', async () => {
        for (const mode of ['no-columns', 'empty'] as const) {
            api.mode = mode;
            const p = prep('wnba', STORM);
            expect('twoForOne' in (await p.run())).toBe(false);
            expect(p.cache).not.toContain(false);
        }
        api.mode = 'down';
        const p = prep('nba', NETS);
        expect((await p.run()).twoForOne).toBeNull();
        expect(p.cache.at(-1)).toBe(false);
    });
});

describe('rendered', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (lg: Lg, id: number, on = true) => {
        const { default: Page } = lg === 'nba' ? await import('../src/pages/nba/team/[id].astro') : await import('../src/pages/wnba/team/[id].astro');
        return container.renderToString(Page, { params: { id: String(id) }, request: new Request(`https://gameonpaper.com/${lg}/team/${id}?season=2026`), locals: { flagOverrides: flags(on) } as unknown as App.Locals });
    };
    const card = (props: Record<string, unknown>) => container.renderToString(TeamTwoForOne, { props: { season: 2026, teamName: 'Brooklyn Nets', tricode: 'BKN', ...props }, locals: { league: 'nba' } as unknown as App.Locals });

    test('the Nets beside the NBA average', async () => {
        const html = await page('nba', NETS);
        expect(html).toContain('<a href="#two-for-one" class="ms-2">2-for-1s</a>');
        expect(cells(html)).toEqual({
            went: ['82', '70.7'], held: ['37', '35.5'], 'go-rate': ['68.9%', '66.6%'], 'extra-went': ['87.8%', '90.3%'], 'extra-held': ['59.5%', '52.9%'],
            net: ['+0.4', '+0.5'], 'net-range': ['-0.4 to +1.2', '+0.3 to +0.7'],
        });
        expect(html).not.toContain('data-small="1"');
        expect(html).not.toContain('Gray:');
    });
    test('the Storm beside the WNBA average', async () => {
        const html = await page('wnba', STORM);
        expect(text(html.split('id="two-for-one-table"')[1].split('</thead>')[0])).toContain('WNBA Avg');
        expect(cells(html)).toMatchObject({ went: ['34', '28.3'], held: ['24', '25.5'], 'go-rate': ['58.6%', '52.6%'] });
    });
    test('a rate under the sample is muted, said in text and explained in the note', async () => {
        const few = FIX.nba.season.filter((r) => r.offense_team_id !== NETS || r.game_id < '0022500330');
        const data = twoForOneCard(few, NETS)!;
        expect(data.team.went).toBeGreaterThanOrEqual(MIN_SAMPLE);
        expect(data.team.held).toBeLessThan(MIN_SAMPLE);
        const html = await card({ data });
        const small = [...html.matchAll(/<tr data-row="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/g)].filter((m) => m[2].includes('data-small="1"')).map((m) => m[1]);
        expect(small).toEqual(['extra-held', 'net', 'net-range']);
        expect(html.match(/text-muted" data-small="1"/g)).toHaveLength(3);
        expect(html.match(/\(small sample\)/g)).toHaveLength(3);
        expect(html).toContain(`Gray: fewer than ${MIN_SAMPLE} possessions.`);
    });
    test('the copy is descriptive, and the "?" opens the glossary definition', async () => {
        const html = await card({ data: twoForOneCard(FIX.nba.season, NETS) });
        expect(text(html)).not.toMatch(/value of|worth|should go/i);
        expect(text(html)).toContain('describes what happened, not what going 2-for-1 causes');
        const id = html.match(/popovertarget="([^"]+)"/)![1];
        expect(html).toContain(`<div id="${id}" popover`);
    });
    test('a failed read says so; off, no section and no link', async () => {
        expect(await card({ data: null })).toContain('The 2025-26 2-for-1 numbers are temporarily unavailable.');
        expect(await page('nba', NETS, false)).not.toContain('two-for-one');
    });

    describe('the play mark', () => {
        const game = (lg: Lg): NbaGame => fromDataApi(GAME[lg], lg);
        const went = (lg: Lg) => FIX[lg].game.rows.filter((r) => r.two_for_one === 'went');
        test.each(['nba', 'wnba'] as const)('%s: each went possession marks one field goal try of its team, at its clock', (lg) => {
            const g = game(lg);
            const ids = wentTwoForOnePlays(g, { teams: teams(lg), rows: FIX[lg].game.rows });
            expect(went(lg)).toHaveLength(2);
            const marked = g.plays.filter((p) => ids.has(p.id));
            expect(marked.map((p) => [p.period, p.teamId])).toEqual(went(lg).map((r) => [r.period, Number(r.offense_team_id === teams(lg).home ? g.home.team.id : g.away.team.id)]));
            marked.forEach((p, i) => expect(Math.abs(seconds(p.clock) - went(lg)[i].first_shot_clock!)).toBeLessThan(1));
            expect(marked.every((p) => p.shootingPlay)).toBe(true);
        });
        test('held and other possessions, an unmapped game and a clock no shot matches mark nothing', () => {
            const g = game('nba');
            const rows = FIX.nba.game.rows;
            expect(wentTwoForOnePlays(g, { teams: teams('nba'), rows: rows.filter((r) => r.two_for_one !== 'went') }).size).toBe(0);
            expect(wentTwoForOnePlays(g, { teams: null, rows }).size).toBe(0);
            expect(wentTwoForOnePlays(g, { teams: teams('nba'), rows: went('nba').map((r) => ({ ...r, first_shot_clock: r.first_shot_clock! + 2 })) }).size).toBe(0);
        });
        test.each([['the plain table', false], ['the filtered table', true]] as const)('%s: the mark sits on those plays alone, with its label', async (_, controls) => {
            const g = game('nba');
            const render = (x: NbaGame) => container.renderToString(NbaPlaysTable, { props: { game: x }, locals: { league: 'nba', flagOverrides: { 'bball-pbp-controls': controls } } as unknown as App.Locals });
            const html = await render({ ...g, twoForOnePlays: wentTwoForOnePlays(g, { teams: teams('nba'), rows: FIX.nba.game.rows }) });
            const rows = [...html.matchAll(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*data-flag="bball-two-for-one"[\s\S]*?<\/tr>/g)].map((m) => text(m[0]));
            expect(rows).toHaveLength(2);
            for (const r of rows) expect(r).toContain(' Went 2-for-1');
            expect(await render(g)).not.toContain('2-for-1');
        });
        test('the route: one more read for a final with the flag on, none off; no rows yet is held for the season window', async () => {
            const run = async (lg: Lg, on = true) => {
                schedule.rows = GAME[lg];
                const id = FIX[lg].game.espn_game_id;
                const a = fakeAstro(`/${lg}/game/${id}`, id, on);
                const r = ok(await prepareBasketballGame(a.astro, lg)) as { game: NbaGame };
                return { marks: r.game.twoForOnePlays, hold: a.cache.at(-1) };
            };
            expect(await run('nba', false)).toMatchObject({ marks: undefined });
            expect(api.calls).toEqual([]);
            const YEAR = 60 * 60 * 24 * 7 * 52;
            expect(await run('nba')).toMatchObject({ hold: { maxAge: YEAR } });
            expect(possessionReads()).toEqual([['nba_stats', 'possessions', { season: '2025', game_id: '0052400101', two_for_one__isnull: 'false', select: 'offense_team_id,period,two_for_one,first_shot_clock', limit: '100' }]]);
            expect((await run('wnba')).marks?.size).toBe(2);
            api.mode = 'no-columns';
            const none = await run('wnba');
            expect(none.marks?.size).toBe(0);
            expect(none.hold).toMatchObject({ maxAge: 6 * 60 * 60 });
            api.mode = 'down';
            expect(await run('nba')).toMatchObject({ marks: undefined, hold: false });
        });
    });
});
