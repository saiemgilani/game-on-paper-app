// Paths to a conference title game (/conferences/paths, 'cfb-title-paths') on every league game of its eight leagues from 2024 to 2026
// (test/fixtures/README.md, cfb-title-paths.json.gz). The tiebreaks are held to the 22 title games those leagues really played.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-title-paths.json.gz', import.meta.url))).toString()) as Record<string, { columns: string[]; rows: unknown[][] }>;
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).map(([k, p]) => [k, p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])))]));
const feed = { fail: false };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        if (feed.fail) throw new Error('down');
        return DATA[table].filter((r) => String(r.season) === query.season);
    },
}));
const { decodePaths, encodePaths, pathBoard, pathConferences, pathDefault, pathOdds, pickedStandings, standings, titleTeams } = await import('../src/utils/titlePaths');
const { preparePaths } = await import('../src/routes/whatIf');
const { default: Page } = await import('../src/components/teamtools/TitlePathsPage.astro');

const NOW = Date.parse('2026-12-24T12:00:00Z');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = false; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function ratings(season: number) {
    const names = new Map(DATA.team_summaries.filter((r) => r.season === season).map((r) => [r.team_id, r]));
    const out = new Map<number, any[]>();
    for (const r of DATA.ratings_weekly.filter((x) => x.season === season)) out.set(r.through_week, [...(out.get(r.through_week) ?? []), { id: String(r.team_id), name: names.get(r.team_id)!.pos_team, conference: names.get(r.team_id)!.conference, rating: r.adj_net }]);
    return out;
}
const boardOf = (season: number, conference: string, week: number | null) => pathBoard(DATA.schedule.filter((r) => r.season === season) as any[], ratings(season), conference, week, NOW)!;
const real = (b: ReturnType<typeof boardOf>['board']) => Object.fromEntries(b.open.map((g) => [g.id, g.actual!]));
const name = (b: ReturnType<typeof boardOf>['board'], i: number) => b.teams[i].name;

describe('the tiebreaks', () => {
    test('give the real title game in all 22 league seasons, from every week', () => {
        let checked = 0;
        for (const season of [2024, 2025, 2026]) for (const conference of pathConferences(season)) {
            for (const week of boardOf(season, conference, null).weeks) {
                const { board } = boardOf(season, conference, week);
                const all = pickedStandings(board, real(board));
                const two = titleTeams(all);
                expect(two.map((t) => board.teams[t].id).sort(), `${season} ${conference} ${week}`).toEqual([...board.finalists!].sort());
                // none of them needed our rating to settle it
                expect(all.flat().filter((p) => two.includes(p.team)).every((p) => p.by !== 'unbroken'), `${season} ${conference}`).toBe(true);
            }
            checked++;
        }
        expect(checked).toBe(22);
    });
    test('by hand: head to head, a sweep of three, common opponents and an unbreakable tie', () => {
        // 0 and 1 both 1-1, and 0 beat 1
        expect(standings(3, [[0, 1], [1, 2], [2, 0]].slice(0, 2) as any)[0]).toMatchObject({ team: 0, by: 'record' });
        const two = standings(4, [[0, 1], [2, 0], [1, 3]]);
        expect(two.find((p) => p.team === 0)!.by).toBe('head to head');
        expect(two.findIndex((p) => p.team === 0)).toBeLessThan(two.findIndex((p) => p.team === 1));
        // 0 beat 1 and 2, who never met: a sweep; all three finish 2-1
        const sweep = standings(7, [[0, 1], [0, 2], [3, 0], [1, 4], [1, 5], [2, 4], [2, 6]]);
        expect(sweep.find((p) => p.team === 0)).toMatchObject({ by: 'head to head', wins: 2, losses: 1 });
        // 0 and 1 never met; both played 2 and 3, 0 beat both
        const common = standings(6, [[0, 2], [0, 3], [4, 0], [1, 2], [3, 1], [1, 5]]);
        expect(common.find((p) => p.team === 0)!.by).toBe('common opponents');
        // two unconnected winners alike in everything
        expect(standings(4, [[0, 2], [1, 3]])[0]).toMatchObject({ team: 0, by: 'unbroken' });
    });
    test('every team has one place, and a shorter list is the top of the full one', () => {
        const { board } = boardOf(2025, 'SEC', 11);
        const [all] = pickedStandings(board, real(board));
        expect(new Set(all.map((p) => p.team)).size).toBe(16);
        const results = [...board.over, ...board.open].map((g): [number, number] => (g.actual ? [g.home, g.away] : [g.away, g.home]));
        expect(standings(16, results, 2)).toEqual(all.slice(0, 2));
    });
    test('the Sun Belt sends a team from each division, whatever the league table says', () => {
        const { board } = boardOf(2026, 'Sun Belt', 11);
        expect(board.divisions!.map((d) => d.teams.length)).toEqual([7, 7]);
        const all = pickedStandings(board, real(board));
        expect(all.map((t) => t.length)).toEqual([7, 7]);
        expect(titleTeams(all).map((t) => board.teams[t].name)).toEqual(['Georgia Southern', 'Louisiana Tech']);
        const odds = pathOdds(board, {});
        for (const d of board.divisions!) expect(d.teams.reduce((n, t) => n + odds.title[t], 0)).toBeCloseTo(1, 9);
        // by hand: 0 and 1 share the lead and never met; 0 lost inside the division, 1 outside it
        const [first] = standings(6, [[0, 4], [0, 5], [2, 0], [1, 2], [1, 3], [4, 1]], 1, { members: [0, 1, 2, 3] });
        expect(first).toMatchObject({ team: 1, by: 'division record' });
    });
    test('the Mid-American keeps a team that lost to both teams it is tied with, as in 2025', () => {
        const { board } = boardOf(2025, 'Mid-American', 12);
        const [all] = pickedStandings(board, real(board));
        expect(all.slice(0, 2).map((p) => [board.teams[p.team].name, p.by])).toEqual([['Western Michigan', 'record'], ['Miami (OH)', 'common opponents']]);
        const results = [...board.over, ...board.open].map((g): [number, number] => (g.actual ? [g.home, g.away] : [g.away, g.home]));
        expect(board.teams[standings(board.teams.length, results)[1].team].name).not.toBe('Miami (OH)');
    });
    test('the Pac-12 can be opened from 2026, its first season with a title game again', () => {
        expect(pathConferences(2025)).not.toContain('Pac-12');
        expect(pathConferences(2026)).toContain('Pac-12');
        // the power conferences end their title games in 2027
        expect(pathConferences(2027)).toEqual(['Conference USA', 'Mid-American', 'Pac-12', 'Sun Belt']);
        expect([pathDefault(2026), pathDefault(2027)]).toEqual(['SEC', 'Conference USA']);
    });
});

describe('the chances', () => {
    const { board } = boardOf(2025, 'SEC', 13);
    test('match every outcome weighed exactly, within the draws', () => {
        const n = board.open.length;
        expect(n).toBeLessThanOrEqual(12);
        const exact = new Array<number>(16).fill(0);
        for (let m = 0; m < 2 ** n; m++) {
            const picks = Object.fromEntries(board.open.map((g, i) => [g.id, Boolean(m & (1 << i))]));
            const p = board.open.reduce((q, g, i) => q * (m & (1 << i) ? g.chance : 1 - g.chance), 1);
            for (const { team } of pickedStandings(board, picks)[0].slice(0, 2)) exact[team] += p;
        }
        const odds = pathOdds(board, {});
        expect(odds.title.reduce((a, b) => a + b, 0)).toBeCloseTo(2, 9);
        // four standard errors of 2,000 draws at 50%
        exact.forEach((p, i) => expect(Math.abs(odds.title[i] - p), name(board, i)).toBeLessThan(0.045));
    });
    test('the same picks always give the same chances, and all picks leave no doubt', () => {
        expect(pathOdds(board, {})).toEqual(pathOdds(board, {}));
        const done = pathOdds(board, real(board));
        expect(done.title.filter((p) => p === 1)).toHaveLength(2);
        expect(done.title.every((p) => p === 0 || p === 1)).toBe(true);
        expect(done.after).toEqual({});
    });
    test("a team's chance is its chances after each result of a game, weighed", () => {
        const odds = pathOdds(board, {});
        for (const g of board.open) {
            const [home, away] = odds.after[g.id];
            if (!home || !away) continue;
            odds.title.forEach((p, i) => { if (Math.abs(home[i] - away[i]) > 1e-9) { const w = (p - away[i]) / (home[i] - away[i]); expect(w).toBeGreaterThan(0); expect(Math.abs(w - g.chance)).toBeLessThan(0.05); } });
        }
    });
});

describe('the board', () => {
    test('a finished season opens with three weeks to play, and only league games count', () => {
        const { board, weeks } = boardOf(2025, 'Big Ten', null);
        expect(board.week).toBe(11);
        expect(weeks).toEqual([13, 12, 11, 10]);
        expect(board.teams).toHaveLength(18);
        expect(board.over.length + board.open.length).toBe(81);
        expect(board.open.every((g) => g.week > 11)).toBe(true);
        expect(boardOf(2025, 'Big Ten', 99).board.week).toBe(11);
        expect(pathBoard([], ratings(2025), 'SEC', null, NOW)).toBeNull();
    });
    test('picks fit in a link, and a broken one is dropped', () => {
        const { board } = boardOf(2025, 'ACC', 12);
        const some = { [board.open[0].id]: true, [board.open[3].id]: false };
        expect(decodePaths(board, encodePaths(board, some))).toEqual(some);
        for (const bad of [null, '', 'h', 'x'.repeat(board.open.length)]) expect(decodePaths(board, bad)).toEqual({});
    });
    test('the page', async () => {
        const cache: Row[] = [];
        const astro = { params: {}, url: new URL('https://gameonpaper.com/conferences/paths?season=2025&conference=ACC&week=13'), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
        const props = await preparePaths(astro);
        expect(cache.some((c) => c.maxAge > 0)).toBe(true);
        const h = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(astro.url), locals: { league: 'cfb' } as any }));
        const text = h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(h).toContain('data-flag="cfb-title-paths"');
        const logos = Array.from(JSDOM.fragment(h).querySelectorAll<HTMLImageElement>('#title-paths img'));
        expect(logos.length).toBeGreaterThan(0);
        expect(logos.every((img) => img.getAttribute('loading') === 'lazy' && img.alt === '')).toBe(true);
        expect(logos.every((img) => img.src.startsWith('/assets/') || img.src.endsWith('&w=120&h=120'))).toBe(true);
        expect(text).toContain('This is the league after Week 13, with the season\'s last games put back.');
        expect(text).toContain('Use the real results');
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
        expect((h.match(/<button[^>]*path-side[^>]*>/g) ?? []).every((b) => / disabled/.test(b))).toBe(true);
    });
    test('every season can be picked from any league: one it has no title game in opens on its default', async () => {
        const props = { season: 2026, seasons: [2027, 2026, 2025, 2024], conference: 'SEC', weeks: [], board: undefined };
        const h = await container.renderToString(Page as any, { props: props as any, request: new Request('https://gameonpaper.com/conferences/paths?season=2026'), locals: { league: 'cfb' } as any });
        const links = (html: string) => Array.from(JSDOM.fragment(html).querySelectorAll<HTMLOptionElement>('#paths-season option'), (o) => o.value);
        expect(links(h)).toEqual(['/conferences/paths', '/conferences/paths?season=2026', '/conferences/paths?season=2025', '/conferences/paths?season=2024']);
        const pac = await container.renderToString(Page as any, { props: { ...props, conference: 'Pac-12' } as any, request: new Request('https://gameonpaper.com/conferences/paths?season=2026'), locals: { league: 'cfb' } as any });
        expect(links(pac).slice(0, 3)).toEqual(['/conferences/paths?conference=Pac-12', '/conferences/paths?season=2026&conference=Pac-12', '/conferences/paths?season=2025']);
    });
    test('a failed read is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = true;
        const cache: Row[] = [];
        const astro = { params: {}, url: new URL('https://gameonpaper.com/conferences/paths'), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
        const props = await preparePaths(astro);
        expect([props.board, astro.response.status, cache.some((c) => c.maxAge > 0)]).toEqual([null, 503, false]);
    });
});

test('once Plus launched, a reader without it gets five places of the league the page opens on', async () => {
    const url = 'https://gameonpaper.com/conferences/paths?season=2025&conference=ACC&week=13';
    const astro = { params: {}, url: new URL(url), locals: { flagOverrides: { 'gop-plus': true } }, cache: { set: () => {} }, response: { headers: new Headers(), status: 200 } } as any;
    const props = await preparePaths(astro);
    const { board } = boardOf(2025, 'SEC', null);
    expect(props.board).toBeUndefined();
    expect(props.weeks).toEqual([]);
    expect(props.sample!.places.map((p) => p.name)).toEqual(pickedStandings(board, {})[0].slice(0, 5).map((p) => name(board, p.team)));
    const h = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(url), locals: { league: 'cfb' } as any }));
    expect((h.match(/<tr[ >]/g) ?? [])).toHaveLength(6);
    expect(h).toContain('id="paths-plus"');
    expect(h).not.toMatch(/client="load"|path-side|NaN|undefined|Choose a winner/);
});
