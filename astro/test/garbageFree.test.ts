// Splits without garbage time ('bball-garbage-free') on real rows: every NBA and Division I team of 2025-26, and Minnesota's players and fives of 2023-24
// (fixtures/README.md: garbage-teams-2026, situations-league-2026 and situations-nba-2024).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}.json.gz`, import.meta.url))).toString());
const LEAGUE = gz('situations-league-2026'), GARBAGE = gz('garbage-teams-2026'), WOLVES = gz('situations-nba-2024');
const rowsOf = (d: any, lg: 'nba' | 'mbb'): any[] => d[lg].map((r: unknown[]) => Object.fromEntries(d.columns.map((c: string, i: number) => [c, r[i]])));
const TEAMS = { nba: [...rowsOf(LEAGUE, 'nba'), ...rowsOf(GARBAGE, 'nba')], mbb: [...rowsOf(LEAGUE, 'mbb'), ...rowsOf(GARBAGE, 'mbb')] };
const MIN = 1610612750;

const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a) }));
import LineupsTab from '../src/components/nba/LineupsTab.astro';
import OnOffTab from '../src/components/nba/OnOffTab.astro';
import { retrieveTeamGarbage, UNIT_LIMIT } from '../src/resources/situational';
import { garbageOnOff, garbageTeams, garbageUnits, sortGarbageTeams, type GarbageTab } from '../src/utils/garbageFree';
import { playerNames, unitLabels } from '../src/utils/lineups';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
/** What the API answers: its filters, its order and its limit over the captured rows. */
const serve = (rows: any[], q: Record<string, string>) => rows.filter((r) => (!q.family || r.family === q.family) && (!q.split || r.split === q.split) && (!q.poss__gte || r.poss >= Number(q.poss__gte)))
    .sort((a, b) => (q.order === '-poss' ? b.poss - a.poss : 0)).slice(0, Number(q.limit));
beforeEach(() => {
    sdv.rows.mockReset().mockImplementation(async (league: 'nba' | 'mbb', table: string, q: Record<string, string>) =>
        serve(q.season === '2024' ? { situational_team: WOLVES.team, situational_player: WOLVES.players, situational_lineup: WOLVES.lineups }[table]! : TEAMS[league], q));
});

describe('the league table', () => {
    test('garbage time and the rest add up to every possession, so the share left out is the garbage rows\' own', () => {
        for (const lg of ['nba', 'mbb'] as const) {
            const rows = TEAMS[lg], of = (team: number, split: string) => rows.find((r) => r.team_id === team && r.split === split);
            const teams = garbageTeams(rows);
            expect(teams).toHaveLength(lg === 'nba' ? 30 : 365);
            for (const t of teams) {
                const all = of(t.team, 'all'), out = of(t.team, 'not_garbage_time'), garbage = of(t.team, 'garbage_time') ?? { poss: 0, opp_poss: 0, pts: 0, opp_pts: 0 };
                for (const k of ['poss', 'opp_poss', 'pts', 'opp_pts']) expect(out[k] + garbage[k], `${t.team} ${k}`).toBe(all[k]);
                expect(t.share).toBeCloseTo((garbage.poss + garbage.opp_poss) / (all.poss + all.opp_poss), 9);
                expect(t.net).toBeCloseTo(t.off! - t.def!, 9);
                expect(t.net! - t.change!).toBeCloseTo((100 * all.pts) / all.poss - (100 * all.opp_pts) / all.opp_poss, 9);
            }
        }
    });
    test('best first: the fewest points allowed and turnovers at the top, and every other column from the largest', () => {
        const teams = garbageTeams(TEAMS.nba), first = (k: Parameters<typeof sortGarbageTeams>[1]) => sortGarbageTeams(teams, k)[0];
        expect(first('def').def).toBe(Math.min(...teams.map((t) => t.def!)));
        expect(first('tov').tov).toBe(Math.min(...teams.map((t) => t.tov!)));
        expect(first('oppTov').oppTov).toBe(Math.max(...teams.map((t) => t.oppTov!)));
        expect(first('share').share).toBe(Math.max(...teams.map((t) => t.share!)));
        expect(first('net').team).toBe(1610612760); // Oklahoma City
    });
    const PAGES = { nba: () => import('../src/pages/nba/teams/garbage-time.astro'), mbb: () => import('../src/pages/mbb/teams/garbage-time.astro') };
    const page = async (l: keyof typeof PAGES, query = '', flags: Record<string, boolean> = bballOnly('bball-garbage-free')) =>
        container.renderToResponse((await PAGES[l]()).default, { request: new Request(`https://gameonpaper.com/${l}/teams/garbage-time${query}`), locals: { preview: true, flagOverrides: flags } as any });
    test('the pages: every team a row, each linking to its own page without garbage time', async () => {
        const nba = await (await page('nba', '?season=2026')).text(), college = await (await page('mbb', '?season=2026&sort=def')).text();
        expect(nba.match(/data-team="/g)).toHaveLength(30);
        expect(college.match(/data-team="/g)!.length).toBeGreaterThan(350);
        expect(nba).toMatch(/href="\/nba\/team\/1610612760\?[^"]*garbage=out"/);
        const okc = nba.split('data-team="1610612760"')[1].split('</tr>')[0], t = garbageTeams(TEAMS.nba).find((r) => r.team === 1610612760)!;
        expect(okc).toContain(`>+${t.net!.toFixed(1)}</td>`);
        expect(okc).toContain(`>${(100 * t.share!).toFixed(1)}%</td>`);
        expect(college).toMatch(/aria-sort="ascending"[^>]*><a [^>]*>DRtg</);
        for (const h of [nba, college]) expect(withoutRoot(h)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    });
    test('locked once Plus launches: the card and no read; off, no page; a failed read is a 503; no rows is said', async () => {
        const locked = await (await page('nba', '', { ...bballOnly('bball-garbage-free'), 'gop-plus': true })).text();
        expect(locked).not.toContain('data-team="');
        await expect(page('nba', '', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
        expect(sdv.rows).not.toHaveBeenCalled();
        sdv.rows.mockResolvedValue([]);
        expect(await (await page('nba')).text()).toContain('id="garbage-none"');
        sdv.rows.mockRejectedValue(new Error('503'));
        expect((await page('nba')).status).toBe(503);
    });
});

describe('the team page with ?garbage=out', () => {
    const reads = async () => {
        const r = await retrieveTeamGarbage('nba', 2024, MIN), names = playerNames(WOLVES.names, []);
        const units = garbageUnits(r.units, r.everyUnit);
        return { raw: r, tab: { out: true, reads: { players: garbageOnOff(r.team, r.players, r.everyPlayer), names, units, labels: unitLabels(r.units, names) } } as GarbageTab & { out: true } };
    };
    test('on and off the floor are the team\'s own total, and the on side is the producer\'s rating', async () => {
        const { raw, tab } = await reads(), team = WOLVES.team.find((r: any) => r.split === 'not_garbage_time');
        expect(tab.reads!.players.length).toBeGreaterThan(10);
        for (const p of tab.reads!.players) {
            const own = raw.players.find((r) => String(r.player_id) === p.id)!;
            expect(p.on.off).toBeCloseTo(own.off_rtg!, 6);
            expect(p.on.def).toBeCloseTo(own.def_rtg!, 6);
            expect(p.on.minutes! + p.offFloor.minutes!).toBeCloseTo(team.minutes, 6);
            // the two sides, weighted by their possessions, are the team
            const poss = own.poss, rest = team.poss - own.poss;
            expect((p.on.off! * poss + (p.offFloor.off ?? 0) * rest) / team.poss).toBeCloseTo((100 * team.pts) / team.poss, 6);
            expect(p.diff.net).toBeCloseTo(p.on.net! - p.offFloor.net!, 9);
        }
        // Gobert and the team both changed a little: the same number over every possession is beside it
        const gobert = tab.reads!.players.find((p) => p.id === '203497')!;
        expect(gobert.withGarbage).not.toBeNull();
        expect(Math.abs(gobert.withGarbage! - gobert.diff.net!)).toBeLessThan(5);
    });
    test('the fives: the most used without garbage time, each beside its rating with it', async () => {
        const { tab } = await reads(), units = tab.reads!.units;
        expect(units).toHaveLength(UNIT_LIMIT);
        expect(units.map((u) => u.row.poss)).toEqual(units.map((u) => u.row.poss).sort((a, b) => b - a));
        for (const u of units) {
            const every = WOLVES.lineups.find((r: any) => r.split === 'all' && r.lineup_id === u.row.lineup_id);
            expect(u.withGarbage).toBe(every.net_rtg);
            expect(u.row.poss).toBeLessThanOrEqual(every.poss);
        }
    });
    const props = { season: 2024, current: 2027, basePath: `/nba/team/${MIN}`, teamName: 'Timberwolves' };
    const onOff = { players: [{ player_id: 203497, games: 76, team_games: 82, minutes_on: 2593, minutes_off: 1356 }], names: new Map([['203497', 'Rudy Gobert']]), wowy: '203497', lines: [], all: false };
    const lineups = { unit: 5, basis: 'advanced', gate: '100', sort: 'poss', dir: 'desc', units: [], labels: [] };
    const render = (Component: any, data: unknown, garbage?: GarbageTab) => container.renderToString(Component, { props: { ...props, data, garbage }, locals: { league: 'nba', preview: true, flagOverrides: bballOnly() } as any });
    test('both sections swap their table and link back; a failed read says so and keeps the section', async () => {
        const { tab } = await reads();
        const on = await render(OnOffTab, onOff, tab), five = await render(LineupsTab, lineups, tab);
        expect(on).toContain('id="on-off-garbage-table"');
        expect(on).not.toContain('id="on-off-table"');
        expect(on).toContain('Rudy Gobert');
        expect(on).toContain('Every possession counts here, garbage time too.');
        expect(on).toContain(`href="/nba/team/${MIN}?season=2024#on-off"`);
        expect(five.split('id="lineups-garbage-table"')[1].split('<tbody>')[1].match(/<tr>/g)).toHaveLength(UNIT_LIMIT);
        expect(five).toContain(`href="/nba/team/${MIN}?season=2024#lineups"`);
        for (const h of [on, five]) expect(withoutRoot(h)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        expect(await render(OnOffTab, onOff, { out: true, reads: null })).toContain('id="on-off-garbage-unavailable"');
        expect(await render(LineupsTab, lineups, { out: true, reads: null })).toContain('id="lineups-garbage-unavailable"');
    });
    test('not asked: the page\'s own table and a link to leave garbage time out; flag off: not a word of it', async () => {
        const on = await render(OnOffTab, onOff, { out: false }), off = await render(OnOffTab, onOff);
        expect(on).toContain('id="on-off-table"');
        expect(on).toContain(`href="/nba/team/${MIN}?season=2024&amp;garbage=out#on-off"`);
        expect(off).not.toContain('arbage');
        expect(await render(LineupsTab, { ...lineups, unit: 3 }, { out: false })).not.toContain('lineups-garbage');
        expect(await render(LineupsTab, lineups)).not.toContain('arbage');
    });
});
