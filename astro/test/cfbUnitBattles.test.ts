// Run and pass battles (/battles, 'cfb-unit-battles') on every FBS game of 2024 and 2026 (test/fixtures/README.md,
// cfb-unit-battles.json.gz), held to a second calculation in Python (`oracle`): there every game is joined to all of its teams' earlier games at once, not walked in order.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-unit-battles.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as { record: Record<string, { graded: number; right: number; brier: number }>; battles: Record<string, (number | null)[]> };
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table)) throw new Error('down');
        return feed.empty.includes(table) ? [] : (DATA[table] ?? []).filter((r) => String(r.season) === query.season);
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { BATTLE_UNITS, PAR, battleChance, unitBattles } = await import('../src/utils/unitBattles');
const { default: MODEL } = await import('../src/static/unit-battles-model.json');
const { prepareBattles } = await import('../src/routes/programBoards');
const { default: Page } = await import('../src/components/teamtools/UnitBattles.astro');

const NOW = Date.parse('2026-12-24T12:00:00Z');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
const of = (table: string, season: number) => DATA[table].filter((r) => r.season === season) as any[];
const board = (season: number, now = NOW) => unitBattles(of('matchup_line', season), of('adv_team_gamelog', season), of('adv_team_gamelog', season - 1), now)!;

describe('the numbers', () => {
    test.each([2024, 2026])('every chance, result and record of %i agrees with the second calculation', (season) => {
        const b = board(season);
        const games = b.weeks.flatMap((w) => w.games);
        expect(games).toHaveLength(season === 2024 ? 764 : 783);
        for (const g of games) for (const t of [g.away, g.home]) {
            const [run, runEpa, pass, passEpa] = oracle.battles[`${g.id}:${t.id}`];
            for (const [unit, chance, epa] of [['run', run, runEpa], ['pass', pass, passEpa]] as const) {
                expect(t.battles[unit].chance).toBeCloseTo(chance!, 5);
                if (epa === null) expect(t.battles[unit]).toMatchObject({ epa: null, won: null, right: null });
                else expect(t.battles[unit].epa).toBeCloseTo(epa, 5);
            }
        }
        for (const u of BATTLE_UNITS) {
            const o = oracle.record[`${season}:${u}`];
            expect(b.record[u]).toMatchObject({ graded: o.graded, right: o.right, decided: o.graded });
            expect(b.record[u]!.brier).toBeCloseTo(o.brier, 5);
        }
    });
    test('the two seasons beat an even split, as the held-out record in the model file says', () => {
        for (const s of [2024, 2026]) for (const u of BATTLE_UNITS) expect(board(s).record[u]!.brier).toBeLessThan(0.25);
        for (const m of Object.values(MODEL.models)) { expect(m.brier).toBeLessThan(m.brier_elo); expect(m.brier_elo).toBeLessThan(m.brier_even); }
        expect(MODEL.holdout).toEqual([2024, 2026]);
    });
    test('a win is more than the average game, and right means the better chance won', () => {
        const all = board(2026).weeks.flatMap((w) => w.games).flatMap((g) => [g.away, g.home]);
        for (const t of all) for (const u of BATTLE_UNITS) {
            const b = t.battles[u];
            if (b.epa === null) continue;
            expect(b.won).toBe(b.epa > PAR[u]);
            expect(b.right).toBe((b.chance! > 0.5) === b.won);
        }
    });
    test('home field turns with the side and is gone on a neutral field; a missing Elo or talent gives no chance', () => {
        const g = of('matchup_line', 2026).find((r) => r.neutral_site === false);
        const even = () => ({ games: 0, off: { run: 0, pass: 0 }, def: { run: 0, pass: 0 } }), none = { home: even(), away: even() }, at = (over: Row, us: 'home' | 'away' = 'home') => battleChance({ ...g, ...over }, us, 'run', none)!;
        expect(at({})).toBeGreaterThan(at({ neutral_site: true }));
        expect(at({}, 'away')).toBeLessThan(at({ neutral_site: true }, 'away'));
        expect(battleChance({ ...g, home_pregame_elo: null }, 'home', 'run', none)).toBeNull();
        expect(battleChance({ ...g, away_talent: null }, 'home', 'pass', none)).toBeNull();
    });
});

describe('what a chance is allowed to know', () => {
    test('a game and everything after it leave its chances alone; the games before it move them', () => {
        const day = '2026-10-15', log = of('adv_team_gamelog', 2026), run = (l: any[]) =>
            new Map(unitBattles(of('matchup_line', 2026), l, of('adv_team_gamelog', 2025), NOW)!.weeks.flatMap((w) => w.games).map((g) => [g.id, g.home.battles.run.chance]));
        const all = run(log), before = run(log.filter((r) => r.start_date < day)), none = run([]);
        const on = of('matchup_line', 2026).filter((r) => r.start_date === day || r.start_date === '2026-10-17').map((r) => Number(r.game_id));
        expect(on.length).toBeGreaterThan(30);
        const first = of('matchup_line', 2026).filter((r) => r.start_date === day).map((r) => Number(r.game_id));
        for (const id of first) expect(all.get(id)).toBe(before.get(id));
        expect(on.filter((id) => all.get(id) !== none.get(id)).length).toBe(on.length);
    });
    test('forecasts sit where the results do, season by season', () => {
        for (const s of [2024, 2026]) for (const u of BATTLE_UNITS) {
            const b = board(s).weeks.flatMap((w) => w.games).flatMap((g) => [g.away.battles[u], g.home.battles[u]]).filter((x) => x.won !== null && x.chance !== null);
            const mean = (f: (x: (typeof b)[number]) => number) => b.reduce((n, x) => n + f(x), 0) / b.length;
            // 2024: run 52.3% against 53.1%, pass 50.2% against 49.6%. 2026: run 53.9% against 54.5%, pass 51.5% against 49.9%. One standard error is 1.3 points.
            expect(Math.abs(mean((x) => x.chance!) - mean((x) => Number(x.won)))).toBeLessThan(0.026);
        }
    });
});

describe('the weeks', () => {
    test('the page opens on the week being played; bowls are one week, games to come first', () => {
        const b = board(2026);
        expect(b.current).toBe('bowls');
        expect(b.weeks.at(-1)!.label).toBe('Bowls and playoff');
        expect(b.weeks.at(-1)!.games.slice(0, 5).map((g) => g.state)).toEqual(['next', 'next', 'next', 'next', 'final']);
        expect(b.weeks.map((w) => w.key).slice(0, 3)).toEqual(['1', '2', '3']);
    });
    test('a game never played does not hold the page on its week, and is listed last', () => {
        const b = board(2024);
        expect(b.current).toBe('bowls');
        const five = b.weeks.find((w) => w.key === '5')!.games;
        expect(five.filter((g) => g.state === 'none').map((g) => g.id)).toEqual([401640992]);
        expect(five.at(-1)!.id).toBe(401640992);
    });
    test('mid-season the current week is the first with a game to come, and later results are not graded', () => {
        const cut = '2026-10-15', rows = of('matchup_line', 2026).map((r) => (r.start_date < cut ? r : { ...r, home_points: null, away_points: null }));
        const b = unitBattles(rows as any, of('adv_team_gamelog', 2026) as any, of('adv_team_gamelog', 2025) as any, Date.parse(cut))!;
        const now = b.weeks.find((w) => w.key === b.current)!;
        expect(now.games.some((g) => g.state === 'next')).toBe(true);
        expect(b.weeks.slice(0, b.weeks.indexOf(now)).flatMap((w) => w.games).some((g) => g.state === 'next')).toBe(false);
        expect(b.record.run!.graded).toBeLessThan(oracle.record['2026:run'].graded);
        expect(unitBattles([], [], [])).toBeNull();
    });
});

describe('the page', () => {
    test('shows a week of games, two rows each, with the season record and no missing values', async () => {
        const { astro, cache } = request('/battles');
        const props = await prepareBattles(astro), page = await html(props, '/battles'), text = shown(page);
        expect(props.season).toBe(2026);
        expect(props.week!.key).toBe('bowls');
        expect(page.match(/<tbody data-game=/g)).toHaveLength(props.week!.games.length);
        expect(text).toContain('Preview');
        expect(text).toContain('964 of 1,558 (62%)');
        expect(text).toContain('0.232');
        expect(text).toContain('62% of run battles and 63% of pass battles');
        expect(text).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
        expect(held(cache)).toBe(true);
        // the table also carries betting lines, weather and pregame EPA on another scale: never asked for
        for (const c of feed.calls) expect(String(c.query.select)).not.toMatch(/spread|over_under|total|temp|wind|weather|_(off|def)_/);
    });
    test('the menus pick a season and a week; an unknown week falls back to the current one', async () => {
        const five = await prepareBattles(request('/battles?season=2024&week=5').astro);
        expect(five.week!.key).toBe('5');
        const page = await html(five, '/battles?season=2024&week=5');
        expect(page).toContain('value="/battles?season=2024&amp;week=6"');
        expect(shown(page)).toContain('No result');
        expect((await prepareBattles(request('/battles?season=2024&week=99').astro)).week!.key).toBe('bowls');
        expect(five.seasons).toEqual([2026, 2025, 2024]);
    });
    test('a failed read is a 503 that is not kept; a season with no games says so', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const table of ['matchup_line', 'adv_team_gamelog']) {
            feed.fail = [table];
            const { astro, cache } = request('/battles');
            const props = await prepareBattles(astro);
            expect([props.board, astro.response.status, held(cache)]).toEqual([null, 503, false]);
            expect(await html(props, '/battles')).toContain('id="battles-unavailable"');
        }
        expect(feed.calls.filter((c) => c.table === 'adv_team_gamelog').map((c) => c.query.season)).toContain('2025');
        feed.fail = []; feed.empty = ['adv_team_gamelog'];
        const lost = request('/battles');
        expect((await prepareBattles(lost.astro)).board).toBeNull();
        expect(held(lost.cache)).toBe(false);
        feed.empty = ['matchup_line'];
        const none = request('/battles'), props = await prepareBattles(none.astro);
        expect([props.board, props.week, held(none.cache)]).toEqual([undefined, null, false]);
        expect(await html(props, '/battles')).toContain('id="battles-empty"');
    });
});

describe('once Plus opened, for a reader without it', () => {
    const page = async (path: string, locals: Row = {}) => {
        const r = request(path);
        r.astro.locals = locals;
        const props = await prepareBattles(r.astro);
        return { props, h: await html(props, path), held: held(r.cache) };
    };
    test('games still to be played are the Plus part', async () => {
        const free = await page('/battles', { ...PLUS_OPEN }), whole = await page('/battles');
        checkFreePart(free.h, whole.h, 'battles-plus');
        expect(whole.h).toContain('Preview');
        expect(free.h.match(/<tbody data-game=/g)?.length ?? 0).toBeLessThan(whole.h.match(/<tbody data-game=/g)!.length);
        expect(free.held).toBe(true);
    });
    test('a week already played is whole, with no card', async () => {
        const free = await page('/battles?season=2024&week=5', { ...PLUS_OPEN }), whole = await page('/battles?season=2024&week=5');
        expect(free.h).toBe(whole.h);
        expect(free.h).toContain('<tbody data-game=');
        expect(free.h).not.toContain('battles-plus');
    });
});
