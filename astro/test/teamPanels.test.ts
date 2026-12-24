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
type Row = { team_id: number; family: string; split: string; poss: number; opp_poss: number; pts: number; opp_pts: number };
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
import { prepareNbaTeam } from '../src/routes/nba/team';
import { possessionBreakdown } from '../src/utils/possessionBreakdown';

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
    test('college: no second chances, ranked among 365 teams; a team with no row has no breakdown', () => {
        const b = possessionBreakdown(rowsOf('mbb'), 127)!;
        expect(b.teams).toBe(365);
        expect(b.lines.map((l) => l.key)).toEqual(['all', 'half_court', 'transition']);
        expect(possessionBreakdown(rowsOf('mbb'), 999999)).toBeNull();
    });
    test('no possession in a situation is a dash, not a zero that ranks', () => {
        const id = teams[0];
        const none = NBA.map((r) => (r.team_id === id && r.split === 'second_chance' ? { ...r, poss: 0, pts: 0 } : r));
        expect(possessionBreakdown(none, id)!.lines[3].offense).toEqual({ poss: 0, share: 0, ppp: null, rank: null });
    });
});

describe('the reads', () => {
    test('one strict read a family; college has no chance rows to ask for', async () => {
        sdv.fn.mockResolvedValue([]);
        await retrieveLeagueBreakdown('nba', 2026);
        await retrieveLeagueBreakdown('mbb', 2026);
        expect(sdv.fn.mock.calls.map((c) => [c[0], c[2].family])).toEqual([['nba', 'all'], ['nba', 'play_type'], ['nba', 'chance'], ['mbb', 'all'], ['mbb', 'play_type']]);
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
