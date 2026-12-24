// The lineup finder ('bball-lineup-finder', ACC-2026-0463) on Boston's and Duke's real 2025-26 lineups (fixtures/README.md: lineup-finder.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const fixture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const F = fixture('lineup-finder.json.gz');
const MBB_STRENGTH = fixture('conferences-mbb-2026.json.gz').team_strength;
const sdv = vi.hoisted(() => ({ rows: vi.fn(), season: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.season(...a) }));
import { retrieveFinder } from '../src/resources/lineupFinder';
import { finderBoard, gamesLeft, NO_FILTERS, parseFinderFilters, parsePicks, type FinderFilters } from '../src/utils/lineupFinder';
import { bballOnly } from './helpers/flags';

const BOS = 1610612738;
beforeEach(() => {
    sdv.season.mockReset().mockResolvedValue(F.nba.players);
    sdv.rows.mockReset().mockImplementation(async ({ namespace: league }: { namespace: string }, table: string) => {
        if (league === 'nba') return ({ game_lineups_used: F.nba.rows, team_strength: F.nba.strength, shot_player_games: F.nba.games } as any)[table];
        return ({ game_lineups_used: F.mbb.rows, team_strength: MBB_STRENGTH, ncaa_player_box: F.mbb.box } as any)[table];
    });
});
const read = () => retrieveFinder('nba', 2026, BOS);
const all = (over: Partial<FinderFilters> = {}): FinderFilters => ({ ...NO_FILTERS, ...over });

describe('the sums', () => {
    test('a pair with both on, and a five, are the producer\'s own season lines', async () => {
        const { rows, games, opponents } = await read();
        const left = gamesLeft(rows, games, opponents, all());
        expect(left.size).toBe(82);
        for (const u of F.nba.units) {
            const board = finderBoard(rows, u.lineup_id.split('-'), left, opponents, null);
            const on = board.combos[0];
            expect(on.key).toBe('1'.repeat(u.n_players));
            expect([on.poss, on.oppPoss, on.pts, on.oppPts], u.lineup_id).toEqual([u.poss, u.opp_poss, u.pts, u.opp_pts]);
            expect(on.minutes).toBeCloseTo(u.minutes, 3);
            expect(on.net!).toBeCloseTo(u.net_rtg, 6);
        }
    });
    test('the combinations split the team\'s season: every possession is in exactly one', async () => {
        const { rows, games, opponents } = await read();
        const left = gamesLeft(rows, games, opponents, all());
        const [team] = finderBoard(rows, [], left, opponents, null).combos;
        const three = finderBoard(rows, ['1628369', '1627759', '1628401'], left, opponents, null);
        expect(three.combos.length).toBeGreaterThan(4);
        for (const k of ['poss', 'oppPoss', 'pts', 'oppPts'] as const) expect(three.combos.reduce((n, c) => n + c[k], 0)).toBe(team[k]);
        // the opponents' average rating is what moves the net, and a season's schedule is close to average
        expect(Math.abs(team.adjusted! - team.net!)).toBeLessThan(2);
        expect(team.error!).toBeCloseTo(100 * 1.18 * Math.sqrt(1 / team.poss + 1 / team.oppPoss), 9);
    });
    test('?with= opens that combination\'s fives, all of them holding it', async () => {
        const { rows, games, opponents } = await read();
        const board = finderBoard(rows, ['1627759', '1628401'], gamesLeft(rows, games, opponents, all()), opponents, '01');
        expect(board.open).toBe('01');
        expect(board.fives.length).toBeGreaterThan(5);
        for (const f of board.fives) { expect(f.players).not.toContain('1627759'); expect(f.players).toContain('1628401'); }
    });
});

describe('the filters', () => {
    test('wins and losses, home and away, and the opponents\' thirds each split the 82 games', async () => {
        const { rows, games, opponents } = await read();
        const n = (f: Partial<FinderFilters>) => gamesLeft(rows, games, opponents, all(f)).size;
        const boston = F.nba.strength.find((t: any) => t.team_id === BOS);
        expect(boston).toBeTruthy();
        expect([n({ result: 'won' }) + n({ result: 'lost' }), n({ venue: 'home' }), n({ venue: 'away' })]).toEqual([82, 41, 41]);
        expect(n({ opponent: 'top' }) + n({ opponent: 'middle' }) + n({ opponent: 'bottom' })).toBe(82);
    });
    test('the last five of what is left, newest', async () => {
        const { rows, games, opponents } = await read();
        const won = gamesLeft(rows, games, opponents, all({ result: 'won' })), five = gamesLeft(rows, games, opponents, all({ result: 'won', recent: '5' }));
        expect(five.size).toBe(5);
        const date = new Map(games.map((g) => [g.id, g.date]));
        const oldest = [...five].map((id) => date.get(id)!).sort()[0];
        expect([...won].filter((id) => date.get(id)! > oldest).every((id) => five.has(id))).toBe(true);
    });
    test('college\'s dates read month first: the last ten games run into the tournament', async () => {
        const { rows, games, opponents } = await retrieveFinder('mbb', 2026, 150);
        const last = gamesLeft(rows, games, opponents, all({ recent: '10' }));
        const days = games.filter((g) => last.has(g.id)).map((g) => g.date).sort();
        expect(days).toHaveLength(10);
        expect(days[0] >= '2026-02-20' && days[9] >= '2026-03-15').toBe(true);
        expect(games.map((g) => g.date).sort()[0].startsWith('2025-11')).toBe(true);
    });
    test('the address: a made-up value is the default, a player off the team is dropped, five at most', () => {
        expect(parseFinderFilters(new URLSearchParams('opponent=best&result=won&games=7'))).toEqual(all({ result: 'won' }));
        expect(parsePicks('1,2,2,9,3,4,5,6', ['1', '2', '3', '4', '5', '6'])).toEqual(['1', '2', '3', '4', '5']);
    });
});

describe('/<league>/lineups/find', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (league: 'nba' | 'mbb', query = '', flagOverrides = bballOnly('bball-lineup-finder')) => {
        const { default: Page } = league === 'nba' ? await import('../src/pages/nba/lineups/find.astro') : await import('../src/pages/mbb/lineups/find.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/lineups/find${query}`), locals: { preview: true, flagOverrides } as any });
    };
    test('no team, no read; a team, its season; two players, their combinations', async () => {
        expect(await (await page('nba')).text()).toContain('Pick a team to start.');
        expect(sdv.rows).not.toHaveBeenCalled();
        const team = await (await page('nba', `?team=${BOS}&season=2026`)).text();
        expect(team).toContain('82 games.');
        expect(team.match(/data-combo="/g)).toHaveLength(1);
        const two = await (await page('nba', `?team=${BOS}&season=2026&players=1627759,1628401&result=won`)).text();
        expect(two.match(/data-combo="/g)!.length).toBeGreaterThan(2);
        expect(two).toContain('With Brown and White: lineups');
        expect(two).toMatch(/games match\./);
        expect(two).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    });
    test('college reads its own box for the names and the games', async () => {
        const html = await (await page('mbb', '?team=150&season=2026')).text();
        expect(html).toContain('38 games.');
        expect(html).not.toMatch(/>#\d{6,}/);
        expect(sdv.season).not.toHaveBeenCalled();
    });
    test('college: a game against a team with no rating is in the net and not in the adjusted net', async () => {
        const { rows, games, opponents } = await retrieveFinder('mbb', 2026, 150);
        const left = gamesLeft(rows, games, opponents, all());
        const [season] = finderBoard(rows, [], left, opponents, null).combos;
        expect(season.adjusted).not.toBeNull();
        const foe = rows[0].opp_team_id, without = opponents.filter((o) => o.team_id !== foe);
        const [less] = finderBoard(rows, [], left, without, null).combos;
        const [rest] = finderBoard(rows.filter((r) => r.opp_team_id !== foe), [], left, opponents, null).combos;
        expect(less.net).toBe(season.net);
        expect(less.adjusted).toBeCloseTo(rest.adjusted!, 9);
    });
    test('a failed read is the 503', async () => {
        sdv.rows.mockRejectedValue(new Error('503'));
        expect((await page('nba', `?team=${BOS}&season=2026`)).status).toBe(503);
    });
});
