// ACC-2026-0389 ('bball-leaderboards-conference'): a conference select on the college leaderboards, on real captures:
// leaderboards-v2-2026.json.gz (the 2025-26 MBB Teams, Impact and Lineups boards), the season's conference rows
// (mbb/dashboards conferences_2026) and the SEC's ncaa_player_crosswalk pairs (college_impact_2026_sec.json.gz), which
// carry the ESPN team id the Impact board's rows lack.
import '../helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { conferenceNames, conferences, readFix } from './dashboardFixtures';
import { withoutRoot } from '../helpers/astroRoot';

type Row = Record<string, any>;
const FX = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/leaderboards-v2-2026.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const SECFIX = readFix<{ sec_espn_team_ids: number[]; crosswalk: { ncaa_player_id: string; espn_team_id: number }[] }>('college_impact_2026_sec.json.gz');
const SEC = new Set(SECFIX.sec_espn_team_ids);
// BB-G27's two boards: the 2025-26 MBB WAR board (player_war) and the 2026-27 Shot Making rows (shot_quality_season)
const WB = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/war-boards-2026.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const CF = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/class-filter-boards.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;

const sdv = vi.hoisted(() => ({ calls: [] as { table: string; q: Record<string, string> }[], crosswalk: null as Row[] | null, rates: null as Row[] | null, foursDown: false }));
function serve(table: string, q: Record<string, string>): Row[] {
    sdv.calls.push({ table, q });
    if (sdv.foursDown && q.n_players === '4') throw new Error('503');
    const t: Record<string, Row[]> = {
        ncaa_rapm: q.select === 'player_id,player' ? FX.mbbNames : FX.mbbImpact, team_season_rates: sdv.rates ?? FX.mbbRates, lineup_seasons: FX.mbbLineups,
        ncaa_player_crosswalk: sdv.crosswalk ?? SECFIX.crosswalk, player_war: WB.mbbWar, shot_quality_season: CF.mbbPoe2027,
    };
    if (!t[table]) throw new Error(`no capture for ${table}`);
    return t[table].filter((r) => !q.poss__gte || r.poss >= Number(q.poss__gte)).slice(0, Number(q.limit ?? 1000));
}
vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    retrieveRows: async (_lg: string, table: string, q: Record<string, string>) => serve(table, q),
    retrieveRowsFrom: async (_src: unknown, table: string, q: Record<string, string>) => serve(table, q),
}));
const conf = vi.hoisted(() => ({ down: false, reads: 0, extra: [] as Record<string, any>[] }));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveConferenceRows: async (season: 2026 | 2027) => {
        conf.reads++;
        if (conf.down) throw new Error('down');
        return { teams: [...conferences(season), ...conf.extra], groups: conferenceNames(season) };
    },
    retrieveSeasonPlayerRows: async () => [],
}));

import { BOARD_CAP, CLASS_CAP, retrieveNcaaPlayerTeams } from '../../src/resources/leaderboards';
import { isSeasonMember } from '../../src/basketball/dashboards';
import { prepareLeaderboards } from '../../src/routes/basketball/leaderboards';
import BasketballLeaderboardsRoute from '../../src/components/routes/BasketballLeaderboardsRoute.astro';
import { FLAGS } from '../../src/utils/features';

const fakeAstro = (query: string, on = true) => ({
    params: {}, url: new URL(`https://gameonpaper.com/mbb/leaderboards${query}`),
    locals: { preview: true, flagOverrides: { 'bball-leaderboards-v2': true, 'bball-war-boards': true, 'bball-leaderboards-conference': on } },
    cache: { set: vi.fn() }, response: { headers: new Headers() },
}) as any;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function board(query: string, on = true) {
    const A = fakeAstro(query, on);
    const data = await prepareLeaderboards(A, 'mbb');
    const html = await container.renderToString(BasketballLeaderboardsRoute, { props: { data }, locals: { league: 'mbb', preview: true } as App.Locals });
    return { data, html, A };
}
const read = (table: string) => sdv.calls.filter((c) => c.table === table && c.q.select !== 'player_id,player');
const ESPN_TEAM = new Map(SECFIX.crosswalk.map((p) => [String(p.ncaa_player_id), p.espn_team_id]));

beforeEach(() => { sdv.calls = []; sdv.crosswalk = null; sdv.rates = null; sdv.foursDown = false; conf.down = false; conf.reads = 0; conf.extra = []; });

test('a preview flag', () => { expect(FLAGS['bball-leaderboards-conference']).toBe('preview'); });

describe('flag off', () => {
    test('no conference read, no select, ?conference= never read: every row at the usual cap', async () => {
        const { data, html } = await board('?season=2026&board=teams&conference=sec', false);
        expect(conf.reads).toBe(0);
        expect(data.conference).toBeUndefined();
        expect(data.rows!.length).toBe(FX.mbbRates.length);
        expect(html).not.toContain('lb-conference');
        await board('?season=2026&conference=sec', false);
        expect(read('ncaa_rapm').at(-1)!.q.limit).toBe(String(BOARD_CAP));
        expect(read('ncaa_player_crosswalk')).toEqual([]);
    });
});

describe('the filter', () => {
    test('no ?conference=: every conference offered, All selected, every row, the usual cap and no crosswalk read', async () => {
        const { data } = await board('?season=2026');
        expect(data.conference!.selected).toBe('all');
        expect(data.conference!.options.find((o) => o.slug === 'sec')).toEqual({ slug: 'sec', label: 'SEC' });
        expect(data.conference!.options.length).toBeGreaterThan(25);
        expect(data.rows!.length).toBe(FX.mbbImpact.filter((r) => r.off_poss >= 100).length);
        expect(read('ncaa_rapm')[0].q.limit).toBe(String(BOARD_CAP));
        expect(read('ncaa_player_crosswalk')).toEqual([]);
    });

    test('Teams: the SEC\'s rows only, by their ESPN team id', async () => {
        const { data } = await board('?season=2026&board=teams&conference=sec');
        expect(data.conference!.selected).toBe('sec');
        const want = FX.mbbRates.filter((r) => SEC.has(Number(r.team_id))).map((r) => Number(r.team_id)).sort();
        expect(want.length).toBe(3);
        expect(data.rows!.map((r) => Number(r.team_id)).sort()).toEqual(want);
    });

    test('Impact: each player mapped to his ESPN team through the season crosswalk; the whole board read', async () => {
        const { data } = await board('?season=2026&conference=sec');
        expect(read('ncaa_player_crosswalk')).toEqual([{ table: 'ncaa_player_crosswalk', q: { season: '2026', select: 'ncaa_player_id,espn_team_id', limit: String(CLASS_CAP) } }]);
        expect(read('ncaa_rapm')[0].q.limit).toBe(String(CLASS_CAP));
        const names = data.rows!.map((r) => r.player).sort();
        expect(names).toEqual(FX.mbbImpact.filter((r) => r.off_poss >= 100 && SEC.has(ESPN_TEAM.get(String(r.player_id)) ?? -1)).map((r) => r.player).sort());
        expect(names).toContain('DARIUS.ACUFF');
        expect(names.length).toBe(9);
        // every team shown is an SEC school (the board's own team names)
        expect(new Set(data.rows!.map((r) => r.team))).toEqual(new Set(['Arkansas', 'Tennessee', 'Vanderbilt', 'Auburn', 'Kentucky', 'Florida']));
    });

    test('a mid-season transfer shows under either team\'s conference, whatever order the crosswalk reads in', async () => {
        const mover = FX.mbbImpact.find((r) => r.off_poss >= 100 && !SEC.has(ESPN_TEAM.get(String(r.player_id)) ?? -1) && !ESPN_TEAM.has(String(r.player_id)))!;
        const secTeam = [...SEC][0];
        for (const pair of [[999_001, secTeam], [secTeam, 999_001]]) {
            sdv.crosswalk = [...SECFIX.crosswalk, ...pair.map((t) => ({ ncaa_player_id: String(mover.player_id), espn_team_id: t }))];
            const { data } = await board('?season=2026&conference=sec');
            expect(data.rows!.map((r) => r.player)).toContain(mover.player);
        }
        expect((await retrieveNcaaPlayerTeams('mbb', 2026)).get(String(mover.player_id))).toEqual([secTeam, 999_001]);
    });

    test('a team with a conference row that was not a D-I member that season is left out', async () => {
        const outsider = 999_002;
        expect(isSeasonMember('mbb', outsider, 2026)).toBe(false);
        conf.extra = [{ team_id: String(outsider), conference_id: 'mbb:sec' }];
        sdv.rates = [...FX.mbbRates, { ...FX.mbbRates.find((r) => SEC.has(Number(r.team_id)))!, team_id: outsider }];
        const { data } = await board('?season=2026&board=teams&conference=sec');
        expect(data.rows!.length).toBe(3);
        expect(data.rows!.some((r) => Number(r.team_id) === outsider)).toBe(false);
    });

    test('Lineups: the SEC\'s units, and the whole board read (the 500-row cap would drop a conference\'s smaller units)', async () => {
        const { data } = await board('?season=2026&board=lineups&conference=sec');
        // the first read of the two only asks whether the season has four-man units
        expect(read('lineup_seasons').find((r) => r.q.n_players !== '4')!.q.limit).toBe(String(CLASS_CAP));
        expect(data.rows!.length).toBe(FX.mbbLineups.filter((r) => SEC.has(Number(r.team_id)) && r.poss >= 75).length);
        expect(data.rows!.every((r) => SEC.has(Number(r.team_id)))).toBe(true);
    });

    test('Lineups: when the read that asks for four-man units fails, the fives still show, 4-man is not offered and the page is not cached', async () => {
        const up = await board('?season=2026&board=lineups&unit=5');
        expect(up.html).toMatch(/>4-man</);
        expect(up.A.cache.set).toHaveBeenLastCalledWith(expect.objectContaining({ maxAge: 6 * 60 * 60 }));
        sdv.foursDown = true;
        const { data, html, A } = await board('?season=2026&board=lineups&unit=4');
        expect(data.controls.unit).toBe(5);
        expect(data.rows!.length).toBeGreaterThan(0);
        expect(html).not.toMatch(/>4-man</);
        expect(A.cache.set.mock.calls).toEqual([[false]]);
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('WAR and Shot Making: their rows\' own ESPN team ids (every captured row resolves to a conference)', async () => {
        const confOf = (season: 2026 | 2027) => new Map(conferences(season).map((r) => [Number(r.team_id), r.conference_id]));
        expect(WB.mbbWar.every((r) => confOf(2026).has(Number(r.team_id)))).toBe(true);
        const war = await board('?season=2026&board=value&conference=sec');
        expect(read('player_war')[0].q.limit).toBe(String(CLASS_CAP));
        const want = WB.mbbWar.filter((r) => confOf(2026).get(Number(r.team_id)) === 'mbb:sec').map((r) => r.player_name).sort();
        expect(want.length).toBe(34);
        expect(war.data.rows!.map((r) => r.player_name).sort()).toEqual(want);
        expect(war.data.cap).toBe(CLASS_CAP);
        const poe = await board('?season=2027&board=poe&qualified=all&conference=sec');
        expect(read('shot_quality_season')[0].q.limit).toBe(String(CLASS_CAP));
        expect(poe.data.rows!.length).toBe(CF.mbbPoe2027.filter((r) => confOf(2027).get(Number(r.team_id)) === 'mbb:sec').length);
        expect(poe.data.rows!.length).toBeGreaterThan(0);
        expect(poe.data.rows!.every((r) => r.team_tricode === 'MIZ')).toBe(true);
    });

    test('an unknown conference is every row', async () => {
        const { data } = await board('?season=2026&board=teams&conference=nope');
        expect(data.conference!.selected).toBe('all');
        expect(data.rows!.length).toBe(FX.mbbRates.length);
        // an unknown slug filters nothing, so it keeps the usual 500-row read
        const impact = await board('?season=2026&conference=nope');
        expect(read('ncaa_rapm').at(-1)!.q.limit).toBe(String(BOARD_CAP));
        expect(impact.data.cap).toBeUndefined();
    });

    test('a failed conference read: no select, every row, and the page is not cached', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        conf.down = true;
        const { data, html, A } = await board('?season=2026&board=teams&conference=sec');
        expect(data.conference).toBeUndefined();
        expect(data.rows!.length).toBe(FX.mbbRates.length);
        expect(html).not.toContain('id="lb-conference"');
        expect(html).toContain('The conference list is temporarily unavailable, so every conference is shown.');
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
        // with no conference asked, a failed read just drops the select, unannounced, and is still not cached
        const plain = await board('?season=2026&board=teams');
        expect(plain.html).not.toContain('lb-conference-unavailable');
        expect(plain.A.response.headers.get('Cache-Control')).toBe('no-store');
        // nothing is filtered, so the read keeps the usual cap
        await board('?season=2026&conference=sec');
        expect(read('ncaa_rapm').at(-1)!.q.limit).toBe(String(BOARD_CAP));
    });

    test('a crosswalk that fills its limit fails the board rather than dropping players', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.crosswalk = Array.from({ length: CLASS_CAP }, (_, i) => ({ ncaa_player_id: String(i), espn_team_id: 1 }));
        await expect(retrieveNcaaPlayerTeams('mbb', 2026)).rejects.toThrow(/filled its/);
        const { data, html } = await board('?season=2026&conference=sec');
        expect(data.rows).toBeNull();
        expect(html).toContain('id="lb-unavailable"');
    });
});

describe('the page', () => {
    test('the select under its flag, SEC chosen; the note says ranks stay D-I-wide; other boards and the season keep it', async () => {
        const { html } = await board('?season=2026&board=teams&conference=sec');
        expect(html).toMatch(/<select id="lb-conference"[^>]*data-flag="bball-leaderboards-conference"/);
        expect(html).toMatch(/<option value="\/mbb\/leaderboards\?season=2026&(amp;)?board=teams"[^>]*>All conferences<\/option>/);
        expect(html).toMatch(/<option value="[^"]*conference=sec"[^>]*selected[^>]*>SEC<\/option>/);
        expect(html).toContain('SEC teams only; ranks, percentiles and shading are still among every D-I team.');
        // the board select keeps the conference
        expect(html).toMatch(/conference=sec&(amp;)?board=lineups/);
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
        const players = await board('?season=2026&conference=sec');
        expect(players.html).toContain('Players on SEC teams only; ranks, percentiles and shading are still among every D-I player.');
    });

    test('a conference with no row on the board says so and links back to every conference', async () => {
        // the WAC has no unit in the lineups capture
        const { data, html } = await board('?season=2026&board=lineups&conference=wac');
        expect(data.conference!.selected).toBe('wac');
        expect(data.rows).toEqual([]);
        expect(html).toMatch(/No WAC row on this board meets its filters yet\. <a href="[^"]*">Show every conference<\/a>\./);
    });
});
