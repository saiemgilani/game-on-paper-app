// The league hub's last seven days behind 'bball-hub-trending' (ACC-2026-0510). Real rows: the hub's own season schedules, the
// producer's pregame projections and player_box lines of the week before two scoreboard captures (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { trendResults, trendStart } from '../../src/utils/hubTrending';
import { bballOnly } from '../helpers/flags';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (u: unknown) => { fetched.push(String(u)); throw new Error(`network: ${String(u)}`); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });
const fix = (p: string) => readFileSync(new URL(`../fixtures/${p}`, import.meta.url));
const gz = (p: string) => JSON.parse(gunzipSync(fix(p)).toString());
const SCHEDULE = gz('hub-season-schedule.json.gz') as Record<string, any[]>;
const WEEK = gz('hub-trending.json.gz') as { rated_priors: Record<string, any[]>; player_box: Record<string, any[]> };
const CASES = [
    { lg: 'nba', board: 'nba/scoreboard-20250115.json', day: '2025-01-15', to: '2025-01-14', from: '2025-01-08', margin: 'wp_prior_exp_home_margin', games: 52 },
    { lg: 'mbb', board: 'mbb/scoreboard-20250222-top25.json', day: '2025-02-22', to: '2025-02-21', from: '2025-02-15', margin: 'exp_home_margin', games: 347 },
] as const;
const week = (c: (typeof CASES)[number]) => SCHEDULE[`${c.lg}:2025`].filter((g) => g.game_date >= c.from && g.game_date <= c.to);
const priors = (c: (typeof CASES)[number]) => WEEK.rated_priors[`${c.lg}:${c.to}`].map((r) => ({ game_id: r.game_id, home_team_id: r.home_team_id, margin: r[c.margin] }));

const sb = vi.fn();
vi.mock('../../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../../src/resources/espn')>()), getScoreboardForDay: (...a: unknown[]) => sb(...a) }));
const rows = vi.fn();
vi.mock('../../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => rows(...a) }));
let container: AstroContainer;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T16:00:00Z'));
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { sb.mockReset(); rows.mockReset(); });

describe('trendResults', () => {
    test('the window is seven days, across a year end', () => {
        expect(trendStart('2025-01-14')).toBe('2025-01-08');
        expect(trendStart('2027-01-03')).toBe('2026-12-28');
    });
    test.each(CASES)('$lg: the five finals furthest from their projection, from the side that did better', (c) => {
        const sched = week(c);
        expect(sched).toHaveLength(c.games);
        const top = trendResults(sched, priors(c));
        expect(top).toHaveLength(5);
        const p = new Map(priors(c).map((r) => [String(r.game_id), r.margin as number]));
        const gaps = sched.filter((g) => g.status_type_completed).map((g) => Math.abs(g.home_score - g.away_score - p.get(String(g.game_id))!)).sort((a, b) => b - a);
        expect(top.map((r) => r.beatBy)).toEqual(gaps.slice(0, 5));
        for (const r of top) {
            expect(r.margin - r.projected).toBeCloseTo(r.beatBy, 10);
            expect(r.margin).toBe(r.score - r.opponentScore);
        }
    });
    test('a road team that did better reads from its own side; no projection, no score or a swapped home side is left out', () => {
        const g = { game_id: 1, game_date: '2025-01-10', status_type_completed: true, home_id: 7, home_abbreviation: 'H', away_abbreviation: 'A', home_score: 100, away_score: 98 };
        const p = { game_id: 1, home_team_id: 7, margin: 9.5 };
        expect(trendResults([g], [p])).toEqual([{ gameId: '1', day: '2025-01-10', home: false, team: 'A', opponent: 'H', score: 98, opponentScore: 100, projected: -9.5, margin: -2, beatBy: 7.5 }]);
        expect(trendResults([g], [{ ...p, margin: null }])).toEqual([]);
        expect(trendResults([g], [{ ...p, home_team_id: 8 }])).toEqual([]);
        expect(trendResults([{ ...g, status_type_completed: false }], [p])).toEqual([]);
        expect(trendResults([{ ...g, home_score: null }], [p])).toEqual([]);
    });
});

describe('/<league> behind bball-hub-trending', () => {
    const dataFrom = (c: (typeof CASES)[number], failing?: string) => async (_src: unknown, table: string) => {
        if (table === failing) throw new Error('503');
        if (table === 'schedule') return week(c);
        if (table === 'rated_priors') return WEEK.rated_priors[`${c.lg}:${c.to}`];
        if (table === 'player_box') return WEEK.player_box[`${c.lg}:${c.to}`] ?? [];
        if (table === 'game_lines') return [];
        throw new Error(`unexpected read ${table}`);
    };
    const render = async (c: (typeof CASES)[number], on = true) => {
        sb.mockResolvedValue({ day: c.day, events: JSON.parse(fix(c.board).toString()).content.sbData.events, degraded: false });
        const { default: Page } = await import(/* @vite-ignore */ `../../src/pages/${c.lg}/index.astro`);
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com/${c.lg}`), locals: { preview: true, flagOverrides: bballOnly('bball-hub', ...(on ? ['bball-hub-trending'] : [])) } as any });
    };
    const reads = () => rows.mock.calls.filter((c) => c[1] !== 'game_lines').map((c) => [c[1], c[2].season, c[2].game_date__gte, c[2].game_date__lte]);
    test('off: none of the three reads, no section', async () => {
        rows.mockImplementation(dataFrom(CASES[0]));
        expect(await render(CASES[0], false)).not.toContain('hub-trending');
        expect(reads()).toEqual([]);
    });
    test('the NBA: both tables over the week before the board, linked to their games', async () => {
        const c = CASES[0];
        rows.mockImplementation(dataFrom(c));
        const html = await render(c);
        expect(reads()).toEqual(['schedule', 'rated_priors', 'player_box'].map((t) => [t, '2025', c.from, c.to]));
        const [results, games] = html.split('id="hub-trending-results"')[1].split('id="hub-trending-games"');
        expect([...results.matchAll(/data-game="(\d+)"/g)].map((m) => m[1])).toEqual(trendResults(week(c), priors(c)).map((r) => r.gameId));
        // the week's best line: Jokic, 43.8 on January 10
        expect(games.split('</tr>')[1]).toMatch(/Nikola Jokic[\s\S]*Jan 10[\s\S]*43\.8/);
        expect(results + games.split('</table>')[0]).not.toMatch(/NaN|undefined/);
    });
    test.each([['rated_priors', 'These results are temporarily unavailable.'], ['player_box', 'These games are temporarily unavailable.']])('a failed %s read says so and keeps the other table', async (table, note) => {
        rows.mockImplementation(dataFrom(CASES[0], table));
        const html = await render(CASES[0]);
        expect(html).toContain(note);
        expect(html).toContain(table === 'player_box' ? 'hub-trending-results' : 'hub-trending-games');
    });
    test('a week with no games (the offseason): no section', async () => {
        rows.mockResolvedValue([]);
        expect(await render(CASES[0])).not.toContain('hub-trending');
    });
    test('college: its own projection column', async () => {
        rows.mockImplementation(dataFrom(CASES[1]));
        const html = await render(CASES[1]);
        expect(rows.mock.calls.find((x) => x[1] === 'rated_priors')![2].select).toBe('game_id,home_team_id,exp_home_margin');
        expect(html).toContain('hub-trending-results');
        expect(html).toContain('No finals from Feb 15 to Feb 21.'); // the fixture carries no college box rows
    });
});
