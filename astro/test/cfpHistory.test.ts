// Playoff history (/playoff/history, 'cfb-playoff-history'): the kept brackets (src/static/cfp-brackets.json) and the 2026 postseason rows of
// cfb.schedule (test/fixtures/README.md, cfp-schedule-2026.json). The expected records were counted a second time in Python from the same rows.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(readFileSync(new URL('./fixtures/cfp-schedule-2026.json', import.meta.url)).toString()) as { columns: string[]; rows: unknown[][] };
const ROWS: Row[] = raw.rows.map((r) => Object.fromEntries(raw.columns.map((c, i) => [c, r[i]])));
const feed = { fail: false, calls: [] as Row[] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, ...query });
        if (feed.fail) throw new Error('down');
        return ROWS;
    },
}));
const { CFP_LAST_KEPT, cfpRecords, finishedGames, gameName, historyBracket, scheduleGames, winnerOf } = await import('../src/utils/cfpHistory');
const { prepareCfpHistory } = await import('../src/routes/cfpHistory');
const { default: Page } = await import('../src/components/teamtools/CfpHistory.astro');

const later = scheduleGames(ROWS as any);
const all = [...finishedGames(), ...later];
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = false; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { cache, astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
const html = async (props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const line = (lines: { key: string; name: string; fields: number; wins: number; losses: number; finals: number; titles: number }[], name: string) => {
    const l = lines.find((x) => x.name === name)!;
    return [l.fields, l.wins, l.losses, l.finals, l.titles];
};

describe('the kept brackets', () => {
    test('twelve seasons: three games in the four-team years, eleven after, every one with a winner', () => {
        const games = finishedGames();
        const count = (s: number) => games.filter((g) => g.season === s).length;
        expect(CFP_LAST_KEPT).toBe(2025);
        for (let s = 2014; s <= 2025; s++) expect(count(s), String(s)).toBe(s < 2024 ? 3 : 11);
        expect(games.every((g) => winnerOf(g) && g.teams[0].seed < g.teams[1].seed)).toBe(true);
        expect(new Set(games.map((g) => g.gameId)).size).toBe(games.length);
    });
    test('each round is played by the winners of the one before it', () => {
        const order = ['first', 'quarterfinal', 'semifinal', 'final'];
        for (const g of finishedGames()) {
            const before = finishedGames().filter((b) => b.season === g.season && order.indexOf(b.round) === order.indexOf(g.round) - 1);
            for (const t of g.teams) {
                const bye = g.season >= 2024 ? g.round === 'first' || (g.round === 'quarterfinal' && t.seed <= 4) : g.round === 'semifinal';
                expect(bye || before.some((b) => winnerOf(b)!.id === t.id), `${g.season} ${g.round} ${t.name}`).toBe(true);
            }
        }
    });
    test('the champions', () => {
        const titles = Object.fromEntries(finishedGames().filter((g) => g.round === 'final').map((g) => [g.season, winnerOf(g)!.name]));
        expect(titles).toEqual({ 2014: 'Ohio State', 2015: 'Alabama', 2016: 'Clemson', 2017: 'Alabama', 2018: 'Clemson', 2019: 'LSU', 2020: 'Alabama', 2021: 'Georgia', 2022: 'Georgia', 2023: 'Michigan', 2024: 'Ohio State', 2025: 'Indiana' });
    });
});

describe('a season still being played', () => {
    test('only the playoff is taken from the postseason rows, with its seeds', () => {
        expect(ROWS.length).toBe(52);
        expect(later.map((g) => [g.round, g.teams.map((t) => t.seed)])).toEqual([
            ['first', [8, 9]], ['first', [6, 11]], ['first', [5, 12]], ['first', [7, 10]],
            ['quarterfinal', [2, 7]], ['quarterfinal', [3, 11]], ['quarterfinal', [1, 8]], ['quarterfinal', [4, 5]],
        ]);
        // an unplayed game has no points, not a 0-0
        expect(later.filter((g) => g.round === 'quarterfinal').every((g) => g.teams.every((t) => t.points === null))).toBe(true);
        // a late kickoff keeps its Eastern day
        expect(later.at(-1)!.date <= '2027-01-01').toBe(true);
    });
    test('a game whose teams are not set, a repeated row and another division are left out', () => {
        const qf = ROWS.find((r) => /Quarterfinal at the Rose/.test(r.notes))!;
        const semi = { ...qf, game_id: 1, notes: 'College Football Playoff Semifinal at the Orange Bowl', home_rank: null };
        const fcs = { ...qf, game_id: 2, notes: 'FCS Championship - Semifinals' };
        expect(scheduleGames([qf, qf, semi, fcs] as any)).toHaveLength(1);
    });
    test('the bracket shows who can still reach each open slot', () => {
        const b = historyBracket(all, 2026)!;
        expect(b.champion).toBeNull();
        expect(b.rounds.map((r) => r.games.length)).toEqual([4, 4, 2, 1]);
        const label = (r: number, g: number, s: number) => (b.rounds[r].games[g][s] as any).label;
        expect(label(2, 0, 0)).toBe('Seed 1 or 8');
        expect(label(2, 1, 1)).toBe('Seed 3 or 11');
        expect(label(3, 0, 0)).toBe('Seed 1, 4, 5 or 8');
        expect(b.field).toHaveLength(12);
    });
    test('before the first round, the quarterfinal shows the bye and the pair it waits on', () => {
        const none = later.filter((g) => g.round === 'first').map((g) => ({ ...g, teams: g.teams.map((t) => ({ ...t, points: null })) }));
        const b = historyBracket(none, 2026)!;
        expect((b.rounds[1].games[0] as any[]).map((s) => s.label)).toEqual(['Seed 1', 'Seed 8 or 9']);
    });
});

describe('the 24-team field, from 2027', () => {
    // 2026's own rows under 2027's rules: its four quarterfinals become second-round games, and seeds reach 24
    const rows = ROWS.filter((r) => /Playoff/.test(r.notes)).map((r) => ({ ...r, season: 2027, notes: r.notes.replace('Quarterfinal', 'Second Round') }));
    const first = rows.find((r) => /First Round/.test(r.notes))!;
    test('a second round is read, with seeds past 12', () => {
        const games = scheduleGames([{ ...first, home_rank: 9, away_rank: 24 }, ...rows.filter((r) => /Second Round/.test(r.notes))] as any);
        expect(games.map((g) => g.round)).toEqual(['first', 'second', 'second', 'second', 'second']);
        expect(games[0].teams.map((t) => t.seed)).toEqual([9, 24]);
        // the same row before 2027 has no such seed
        expect(scheduleGames([{ ...first, season: 2026, home_rank: 9, away_rank: 24 }] as any)).toEqual([]);
    });
    test('each open slot names who can reach it, and a bye is won or lost in the second round', () => {
        const [game] = scheduleGames([{ ...first, home_rank: 9, away_rank: 24 }] as any);
        const b = historyBracket([game], 2027)!;
        expect(b.rounds.map((r) => `${r.name} ${r.games.length}`)).toEqual(['First Round 8', 'Second Round 8', 'Quarterfinals 4', 'Semifinals 2', 'National Championship 1']);
        const slot = (r: number, g: number) => (b.rounds[r].games[g] as any[]).map((s) => s.label ?? s.seed);
        expect(slot(0, 0)).toEqual(['Seed 16', 'Seed 17']);
        const through = game.teams[0].points! > game.teams[1].points! ? 9 : 24;
        expect(slot(1, 1)).toEqual(['Seed 8', through]);
        expect(slot(1, 0)).toEqual(['Seed 1', 'Seed 16 or 17']);
        expect(slot(4, 0)).toEqual(['Semifinal winner', 'Semifinal winner']);
        const second = { ...game, round: 'second' as const, teams: [{ ...game.teams[0], seed: 8, points: 30 }, { ...game.teams[1], seed: 24, points: 20 }] };
        expect(cfpRecords([game, second]).byes).toEqual({ wins: 1, losses: 0 });
        expect(cfpRecords([{ ...second, round: 'quarterfinal' }]).byes).toEqual({ wins: 0, losses: 0 });
    });
});

describe('the brackets', () => {
    test('every finished game sits in its place, its winner carried on', () => {
        for (let s = 2014; s <= 2025; s++) {
            const b = historyBracket(all, s)!;
            const slots = b.rounds.flatMap((r) => r.games.flat()) as any[];
            expect(slots.every((x) => x.teamId && /^\d+$/.test(x.text)), String(s)).toBe(true);
            expect(slots.filter((x) => x.won)).toHaveLength(slots.length / 2);
            for (let r = 1; r < b.rounds.length; r++) {
                b.rounds[r].games.forEach((game, i) => {
                    const feeds = b.rounds[r].games.length === b.rounds[r - 1].games.length ? [b.rounds[r - 1].games[i]] : [b.rounds[r - 1].games[2 * i], b.rounds[r - 1].games[2 * i + 1]];
                    for (const f of feeds as any[][]) expect((game as any[]).map((x) => x.teamId)).toContain(f.find((x) => x.won).teamId);
                });
            }
        }
        expect(historyBracket(all, 2013)).toBeNull();
    });
});

describe('the records', () => {
    const r = cfpRecords(all);
    test('match the second count', () => {
        expect(r.played).toBe(56);
        expect(r.played - r.chalk).toBe(r.upsets.length);
        expect(line(r.seeds, '1')).toEqual([13, 15, 7, 9, 5]);
        expect(line(r.seeds, '4')).toEqual([13, 4, 10, 2, 2]);
        expect(line(r.seeds, '8')).toEqual([3, 5, 1, 1, 1]);
        expect(line(r.schools, 'Alabama')).toEqual([9, 10, 6, 6, 3]);
        expect(line(r.schools, 'Miami')).toEqual([2, 4, 1, 1, 0]);
        expect(line(r.conferences, 'SEC')).toEqual([23, 22, 15, 10, 6]);
        expect(line(r.conferences, 'Big Ten')).toEqual([18, 17, 13, 5, 4]);
        expect(line(r.conferences, 'Independent')).toEqual([3, 3, 2, 1, 0]);
        expect(line(r.conferences, 'Pac-12')).toEqual([4, 2, 4, 2, 0]);
    });
    test('the byes: Indiana is the one that has won', () => {
        expect(r.byes).toEqual({ wins: 1, losses: 7 });
    });
    test('the widest upset is a No. 10 seed over a No. 2', () => {
        expect([r.upsets[0].winner.name, r.upsets[0].loser.name, r.upsets[0].gap, gameName(r.upsets[0].game)]).toEqual(['Miami', 'Ohio State', 8, 'Quarterfinal, Goodyear Cotton Bowl']);
    });
});

describe('the page', () => {
    test('the newest season by default, one read, held', async () => {
        const { astro, cache } = request('/playoff/history');
        const props = await prepareCfpHistory(astro);
        expect(props.season).toBe(2026);
        expect(feed.calls).toHaveLength(1);
        expect(feed.calls[0]).toMatchObject({ table: 'schedule', season__gte: '2026', season_type_id: '3' });
        expect(cache.some((c) => c.maxAge > 0)).toBe(true);
        const h = await html(props, '/playoff/history');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-playoff-history"');
        expect(text).toContain('Teams that skipped the first round are 1-7 in their first game.');
        expect(text).toContain('still being played');
        expect(text).toContain('Seed 1 or 8');
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
        expect(h).toContain('/game/401769070');
    });
    test('a past season names its champion', async () => {
        const text = shown(await html(await prepareCfpHistory(request('/playoff/history?season=2024').astro), '/playoff/history?season=2024'));
        expect(text).toContain('No. 8 seed Ohio State won the title. The top four seeds skipped the first round.');
        const four = shown(await html(await prepareCfpHistory(request('/playoff/history?season=2014').astro), '/playoff/history?season=2014'));
        expect(four).toContain('No. 4 seed Ohio State won the title. The field was four teams.');
        expect(four).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test('a failed read keeps the finished playoffs, says so, and is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = true;
        const { astro, cache } = request('/playoff/history');
        const props = await prepareCfpHistory(astro);
        expect([props.season, props.missingAfter, astro.response.status]).toEqual([2025, 2025, 503]);
        expect(cache.some((c) => c.maxAge > 0)).toBe(false);
        expect(shown(await html(props, '/playoff/history'))).toContain('Playoffs after 2025 could not be loaded.');
    });
});
