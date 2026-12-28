// The team page's possession breakdown ('bball-possession-breakdown', ACC-2026-0505) and college resume ('bball-team-resume',
// ACC-2026-0507): the reads, the page step (a flag off reads nothing; a failed read keeps the page and is never cached) and the
// templates. Real rows: every NBA and Division I team's 2025-26 splits and the 2026 team sheets (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiSeasonPlayerRows } from './nba/rows';
import { bballOnly } from './helpers/flags';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input)); throw new Error('no network in tests'); });
afterAll(() => { expect(fetched).toEqual([]); });
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const LEAGUE = gz('situations-league-2026');
type Row = BreakdownRow & { family: string };
const possessionBreakdown = (rows: BreakdownRow[], id: number, pro = true) => breakdownOf(rows, id, pro);
const rowsOf = (lg: 'nba' | 'mbb'): Row[] => LEAGUE[lg].map((r: unknown[]) => Object.fromEntries(LEAGUE.columns.map((c: string, i: number) => [c, r[i]])));
const SHEETS = gz('bracketology-mbb-2026').resume as any[];

const sdv = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.fn(...a) }));
const oracle = JSON.parse(readFileSync(new URL('./fixtures/nba/league_context.json', import.meta.url)).toString());
const shots = JSON.parse(readFileSync(new URL('./fixtures/nba/shots.json', import.meta.url)).toString()) as any[];
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => apiSeasonPlayerRows(),
    retrieveLeagueContextRows: async () => oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 }))
        .concat({ season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 }),
    retrieveTeamShots: async (_s: number, teamId: number) => shots.filter((s) => s.team_id === teamId),
}));

import PossessionBreakdown from '../src/components/nba/PossessionBreakdown.astro';
import TeamResume from '../src/components/nba/TeamResume.astro';
import { NETS_TEAM_ID } from '../src/nba/data/teams';
import { retrieveTeamResume } from '../src/resources/bracketology';
import { retrieveLeagueBreakdown } from '../src/resources/situational';
import { ordinal } from '../src/utils/misc';
import { prepareNbaTeam } from '../src/routes/nba/team';
import { COUNT_COLUMNS, possessionBreakdown as breakdownOf, type BreakdownRow } from '../src/utils/possessionBreakdown';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
beforeEach(() => { sdv.fn.mockReset(); });
/** The API's own answer to retrieveLeagueBreakdown's reads. */
const api = (lg: 'nba' | 'mbb') => async (_l: string, table: string, q: Record<string, string>) => {
    if (table !== 'situational_team') throw new Error(`unexpected read ${table}`);
    return rowsOf(lg).filter((r) => r.family === q.family);
};

describe('possessionBreakdown', () => {
    const NBA = rowsOf('nba');
    const teams = [...new Set(NBA.map((r) => r.team_id))];
    test('every team: transition and half court are the whole of each end, and the season is their weighted average', () => {
        expect(teams).toHaveLength(30);
        for (const id of teams) {
            const b = possessionBreakdown(NBA, id)!;
            expect(b.lines.map((l) => l.key)).toEqual(['all', 'half_court', 'transition', 'second_chance']);
            const [all, half, fast] = b.lines;
            for (const end of ['offense', 'defense'] as const) {
                expect(half[end].poss + fast[end].poss).toBe(all[end].poss);
                expect(half[end].share! + fast[end].share!).toBeCloseTo(1, 10);
                expect(half[end].share! * half[end].ppp! + fast[end].share! * fast[end].ppp!).toBeCloseTo(all[end].ppp!, 10);
                expect(fast[end].ppp!).toBeGreaterThan(half[end].ppp!);
            }
        }
    });
    test('the rank: most points scored is first on offense, fewest allowed first on defense, ties share it', () => {
        const at = (end: 'offense' | 'defense', rank: number) => teams.map((id) => possessionBreakdown(NBA, id)!.lines[1][end]).filter((s) => s.rank === rank);
        const ppp = (f: (r: Row) => number) => NBA.filter((r) => r.split === 'half_court').map(f);
        expect(at('offense', 1)[0].ppp).toBe(Math.max(...ppp((r) => r.pts / r.poss)));
        expect(at('defense', 1)[0].ppp).toBe(Math.min(...ppp((r) => r.opp_pts / r.opp_poss)));
        const twin = NBA.concat(NBA.filter((r) => r.team_id === teams[0]).map((r) => ({ ...r, team_id: -1 })));
        expect(possessionBreakdown(twin, -1)!.lines.map((l) => l.offense.rank)).toEqual(possessionBreakdown(twin, teams[0])!.lines.map((l) => l.offense.rank));
    });
    test('college: ranked among 365 teams, second chances in a season that has them; a team with no row has no breakdown', () => {
        const mbb = rowsOf('mbb');
        const b = possessionBreakdown(mbb, 127, false)!;
        expect(b.teams).toBe(365);
        expect(b.lines.map((l) => l.key)).toEqual(['all', 'half_court', 'transition', 'second_chance']);
        // a season built before December 2026 has no chance rows
        expect(possessionBreakdown(mbb.filter((r) => r.family !== 'chance'), 127, false)!.lines.map((l) => l.key)).toEqual(['all', 'half_court', 'transition']);
        expect(possessionBreakdown(mbb, 999999, false)).toBeNull();
    });
    test('the rates are the counts divided, on both ends, and rebuild the points', () => {
        for (const id of teams) {
            const own = NBA.find((r) => r.team_id === id && r.split === 'all')!;
            const { offense, defense } = possessionBreakdown(NBA, id)!.lines[0].rates!;
            expect(offense.efg.value).toBeCloseTo((own.fgm! + 0.5 * own.fg3m!) / own.fga!, 12);
            expect(offense.fg3a.value).toBeCloseTo(own.fg3a! / own.fga!, 12);
            expect(offense.ft.value).toBeCloseTo(own.fta! / own.fga!, 12);
            expect(offense.tov.value).toBeCloseTo(own.tov! / own.poss, 12);
            expect(defense.efg.value).toBeCloseTo((own.opp_fgm! + 0.5 * own.opp_fg3m!) / own.opp_fga!, 12);
            expect(defense.fg3a.value).toBeCloseTo(own.opp_fg3a! / own.opp_fga!, 12);
            expect(defense.ft.value).toBeCloseTo(own.opp_fta! / own.opp_fga!, 12);
            expect(defense.tov.value).toBeCloseTo(own.opp_tov! / own.opp_poss, 12);
            // points = twice eFG% times FGA, plus made free throws, which are never more than the attempts
            const made = own.pts - 2 * offense.efg.value! * own.fga!;
            expect(made).toBeGreaterThan(0.6 * own.fta!);
            expect(made).toBeLessThan(own.fta!);
        }
    });
    test("a rate's rank: 1 is the best for the team, so the defense's turnovers rank high to low and its shooting low to high", () => {
        const first = (end: 'offense' | 'defense', key: 'efg' | 'ft' | 'tov') => teams.map((id) => possessionBreakdown(NBA, id)!.lines[1].rates![end][key]).find((r) => r.rank === 1)!.value;
        const all = (f: (r: Row) => number) => NBA.filter((r) => r.split === 'half_court').map(f);
        expect(first('offense', 'efg')).toBe(Math.max(...all((r) => (r.fgm! + 0.5 * r.fg3m!) / r.fga!)));
        expect(first('offense', 'ft')).toBe(Math.max(...all((r) => r.fta! / r.fga!)));
        expect(first('offense', 'tov')).toBe(Math.min(...all((r) => r.tov! / r.poss)));
        expect(first('defense', 'efg')).toBe(Math.min(...all((r) => (r.opp_fgm! + 0.5 * r.opp_fg3m!) / r.opp_fga!)));
        expect(first('defense', 'ft')).toBe(Math.min(...all((r) => r.opp_fta! / r.opp_fga!)));
        expect(first('defense', 'tov')).toBe(Math.max(...all((r) => r.opp_tov! / r.opp_poss)));
        // tied teams share a rank
        const twin = NBA.concat(NBA.filter((r) => r.team_id === teams[0]).map((r) => ({ ...r, team_id: -1 })));
        expect(possessionBreakdown(twin, -1)!.lines.map((l) => l.rates)).toEqual(possessionBreakdown(twin, teams[0])!.lines.map((l) => l.rates));
        expect(possessionBreakdown(twin, -1)!.lines[1].rates!.offense.efg.rank).toBe(possessionBreakdown(NBA, teams[0])!.lines[1].rates!.offense.efg.rank);
    });
    test('no attempt is a dash, and a team without counts is left out of the ranks', () => {
        const id = teams[0];
        const none = NBA.map((r) => (r.team_id === id && r.split === 'transition' ? { ...r, fga: 0, fgm: 0, fg3a: 0, fg3m: 0 } : r));
        expect(possessionBreakdown(none, id)!.lines[2].rates!.offense.efg).toEqual({ value: null, rank: null });
        const best = teams.find((t) => possessionBreakdown(NBA, t)!.lines[0].rates!.offense.efg.rank === 1)!;
        const second = teams.find((t) => possessionBreakdown(NBA, t)!.lines[0].rates!.offense.efg.rank === 2)!;
        const uncounted = NBA.map((r) => (r.team_id === best ? { ...r, fga: null } : r));
        expect(possessionBreakdown(uncounted, second)!.lines[0].rates!.offense.efg.rank).toBe(1);
        expect(possessionBreakdown(uncounted, best)!.lines[0].rates).toBeUndefined();
    });
    test("a rate the situation's definition sets is left out: a second chance's shots, transition's turnovers, the pros' transition free throws", () => {
        const shown = (rows: Row[], id: number, pro: boolean) => Object.fromEntries(possessionBreakdown(rows, id, pro)!.lines.map((l) =>
            [l.key, Object.entries(l.rates!.offense).filter(([, r]) => r.value !== null).map(([k]) => k)]));
        const every = ['efg', 'fg3a', 'ft', 'tov'];
        expect(shown(NBA, teams[0], true)).toEqual({ all: every, half_court: every, transition: ['efg', 'fg3a'], second_chance: ['tov'] });
        expect(shown(rowsOf('mbb'), 127, false)).toEqual({ all: every, half_court: every, transition: ['efg', 'fg3a', 'ft'], second_chance: ['tov'] });
        // three-point rate is a style: no rank
        expect(possessionBreakdown(NBA, teams[0])!.lines.every((l) => l.rates!.offense.fg3a.rank === null)).toBe(true);
    });
    test('a season built before the counts has no rates', () => {
        const before = NBA.map((r) => ({ ...r, ...Object.fromEntries(COUNT_COLUMNS.flatMap((c) => [[c, null], [`opp_${c}`, null]])) }));
        expect(possessionBreakdown(before, teams[0])!.lines.some((l) => 'rates' in l)).toBe(false);
    });
    test('no possession in a situation is a dash, not a zero that ranks', () => {
        const id = teams[0];
        const none = NBA.map((r) => (r.team_id === id && r.split === 'second_chance' ? { ...r, poss: 0, pts: 0 } : r));
        expect(possessionBreakdown(none, id)!.lines[3].offense).toEqual({ poss: 0, share: 0, ppp: null, rank: null });
    });
});

describe('the reads', () => {
    test('one strict read a family, with the counts of both ends', async () => {
        sdv.fn.mockResolvedValue([]);
        await retrieveLeagueBreakdown('nba', 2026);
        await retrieveLeagueBreakdown('mbb', 2026);
        expect(sdv.fn.mock.calls.map((c) => [c[0], c[2].family])).toEqual([['nba', 'all'], ['nba', 'play_type'], ['nba', 'chance'], ['mbb', 'all'], ['mbb', 'play_type'], ['mbb', 'chance']]);
        for (const c of sdv.fn.mock.calls) expect(c[2].select.split(',')).toEqual(expect.arrayContaining(COUNT_COLUMNS.flatMap((k) => [k, `opp_${k}`])));
        expect(sdv.fn.mock.calls.every((c) => c[1] === 'situational_team' && c[4] === true && Number(c[2].limit) >= 730)).toBe(true);
    });
    test("the team's latest sheet", async () => {
        sdv.fn.mockResolvedValue([]);
        expect(await retrieveTeamResume('mbb', 2026, 127)).toBeNull();
        expect(sdv.fn).toHaveBeenCalledWith('mbb', 'team_resume', { season: '2026', team_id: '127', order: '-as_of_date', limit: '1' }, expect.any(Number), true);
    });
});

describe('the NBA team page', () => {
    const run = async (...flags: string[]) => {
        const cache: unknown[] = [];
        const url = new URL(`https://gameonpaper.com/nba/team/${NETS_TEAM_ID}?season=2026`);
        const r = await prepareNbaTeam({
            params: { id: String(NETS_TEAM_ID) }, url, locals: { preview: true, flagOverrides: bballOnly(...flags) }, cache: { set: (v: unknown) => cache.push(v) },
            response: { headers: new Headers() }, request: new Request(url),
        } as any);
        if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r));
        return { r, cache };
    };
    test('off: no read and no key; the resume is college only', async () => {
        const { r } = await run();
        expect('breakdown' in r || 'resume' in r).toBe(false);
        expect('resume' in (await run('bball-team-resume')).r).toBe(false);
        expect(sdv.fn).not.toHaveBeenCalled();
    });
    test('on: the breakdown; a failed read is null and the page is not cached', async () => {
        sdv.fn.mockImplementation(api('nba'));
        const { r, cache } = await run('bball-possession-breakdown');
        expect(r.breakdown).toEqual(possessionBreakdown(rowsOf('nba'), NETS_TEAM_ID));
        expect(cache).not.toContain(false);
        sdv.fn.mockRejectedValue(new Error('503'));
        const failed = await run('bball-possession-breakdown');
        expect(failed.r.breakdown).toBeNull();
        expect(failed.cache.at(-1)).toBe(false);
    });
});

describe('the templates', () => {
    const cells = (html: string) => [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
    const breakdown = (data: unknown, league = 'nba') => container.renderToString(PossessionBreakdown, { props: { data, season: 2026, teamName: 'Brooklyn Nets' }, locals: { league } as any });
    test('the breakdown: a table an end, the counts and rank as published; the two states with no table', async () => {
        const data = possessionBreakdown(rowsOf('nba'), NETS_TEAM_ID)!;
        const html = await breakdown(data);
        const own = rowsOf('nba').find((r) => r.team_id === NETS_TEAM_ID && r.split === 'transition')!;
        const [offense, defense] = html.split('data-end="defense"');
        const shots = offense.split('data-rates="offense"')[1];
        expect(cells(shots).slice(8)).toEqual([expect.stringMatching(/^\d+\.\d%$/), expect.stringMatching(/^\d+\.\d%$/), '—', '—', '—', '—', '—', expect.stringMatching(/^\d+\.\d%$/)]);
        expect(shots).toContain(`title="${ordinal(data.lines[0].rates!.offense.efg.rank!)} of 30"`);
        expect(html.match(/id="possessions-rates-note"/g)).toHaveLength(1);
        const before = { ...data, lines: data.lines.map(({ rates, ...l }) => l) };
        expect(await breakdown(before)).not.toMatch(/data-rates|possessions-rates-note/);
        expect(cells(offense).slice(8, 12)).toEqual([own.poss.toLocaleString('en-US'), expect.stringMatching(/^\d+\.\d%$/), (own.pts / own.poss).toFixed(2), String(data.lines[2].offense.rank)]);
        expect(cells(defense)[8]).toBe(own.opp_poss.toLocaleString('en-US'));
        expect(html).not.toMatch(/NaN|undefined|Infinity/);
        expect(await breakdown(null)).toContain('temporarily unavailable');
        expect(await breakdown('none')).toContain('No 2025-26 possessions for Brooklyn Nets yet.');
    });
    test("the resume is the team sheet's row, with the bracketology link only while that page is on", async () => {
        const sheet = { ...SHEETS.find((r) => r.team_id === 127), as_of_date: '2026-04-07' };
        const html = async (data: unknown, on = true) => container.renderToString(TeamResume, {
            props: { data, season: 2026, teamName: 'Michigan State Spartans' }, locals: { league: 'mbb', preview: true, flagOverrides: { 'bball-bracketology': on } } as any,
        });
        const page = await html(sheet);
        expect(cells(page)).toEqual([`${sheet.wins}-${sheet.losses}`, String(sheet.net_estimate_rank), String(sheet.rpi_rank), String(sheet.sos_rank), `+${sheet.wab.toFixed(1)}`, String(sheet.wab_rank),
            ...[1, 2, 3, 4].map((k) => `${sheet[`quad${k}_w`]}-${sheet[`quad${k}_l`]}`)]);
        expect(page).toContain('/mbb/bracketology?season=2026&amp;view=resume');
        expect(page).toContain('April 7, 2026');
        expect(await html(sheet, false)).not.toContain('/mbb/bracketology');
        expect(await html(null)).toContain('temporarily unavailable');
        expect(await html('none')).toContain('No 2025-26 resume');
    });
});
