// @vitest-environment jsdom
// ACC-2026-0531: the shared shot controls in the browser, on Brooklyn's 2025-26 shots (fixtures/nba/shot_views_nets_2026.json.gz):
// a view, a size, a comparison and both filters redraw the charts and the FG line, and the URL and the lineup form follow.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import ShotDashboard from '../../src/components/nba/ShotDashboard.svelte';
import GameShotFilters from '../../src/components/nba/charts/GameShotFilters.svelte';
import { NO_FILTERS, shotLine, type FilterShot } from '../../src/basketball/shotFilters';
import { leagueContextFromRows } from '../../src/nba/adapters';
import { onDrawnCourt } from '../../src/nba/charts/gameShotChart';
import { describeHex } from '../../src/nba/charts/hexShotChart';
import { DENSITY_LEVELS, renderDensityChart } from '../../src/nba/charts/densityChart';
import { leagueContext } from '../../src/nba/dashboard';
import { shootingLine } from '../../src/nba/data/aggregate';
import { fmtInt } from '../../src/nba/format';
import { baselineOf, buildShotView, DEFAULT_VIEW, dot, filterViewShots, GAME_VIEW, garbageMatcher, isoClockSeconds, opponentRanks, packLeague, packShots, seasonContext, type ShotViewState, type ViewShot } from '../../src/nba/shotViews';
import { selectElement } from '../../src/utils/selectElement';

const fx = JSON.parse(gunzipSync(readFileSync(`${process.cwd()}/test/fixtures/nba/shot_views_nets_2026.json.gz`)).toString());
const inGarbage = garbageMatcher(fx.garbage);
const shots: ViewShot[] = fx.shots.map((r: any[]) => {
    const [game_id, , , x_legacy, y_legacy, shot_distance, shot_value, shot_result, period, clock] = r;
    return { game_id, x_legacy, y_legacy, shot_distance, shot_value, shot_result, ...(inGarbage(game_id, period, isoClockSeconds(clock)) ? { garbage: true } : {}) };
});
const opponents = opponentRanks(fx.ranks, fx.opponents.map(([game_id, opponent_id]: [string, number]) => ({ game_id, opponent_id })))!;
const league = leagueContext(shots); // any real context: the page's own is the league's
const nba = leagueContextFromRows(JSON.parse(readFileSync(`${process.cwd()}/test/fixtures/nba/league_context.json`).toString()).hexes
    .map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })));

let app: Record<string, unknown> | null = null;
let target: HTMLElement;
beforeEach(() => {
    // a chart draws once it is measured: 500 px wide
    vi.stubGlobal('ResizeObserver', class { constructor(private f: (e: any[]) => void) {} observe() { this.f([{ contentRect: { width: 500 } }]); } disconnect() {} });
    window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as any;
    document.body.innerHTML = '';
    target = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { if (app) unmount(app); app = null; vi.unstubAllGlobals(); });

const line = () => target.querySelector('[data-shot-views-line]')!.textContent!.replace(/\s+/g, ' ').trim();
const press = (text: string) => { [...target.querySelectorAll('button')].find((b) => b.textContent === text)!.click(); flushSync(); };
const choose = (label: string, value: string) => {
    const el = selectElement(target, `select[aria-label="${label}"]`)!;
    el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); flushSync();
};
const chart = () => target.querySelector('#nba-hex svg, svg.nba-chart')!;

describe('ShotDashboard', () => {
    const start = (start: ShotViewState = DEFAULT_VIEW, packed = true, against = league) => {
        app = mount(ShotDashboard, { target, props: { shots: packed ? packShots(shots) : shots, league: packed ? packLeague(against) : against, setup: { opponents, garbage: true, start }, subject: 'Brooklyn Nets 2025-26', subjectLabel: 'Team' } });
        flushSync();
    };
    test('each view draws its own marks, and only the views with bins offer a size', () => {
        history.replaceState(null, '', '/nba/team/1610612751?season=2026');
        start();
        const size = () => selectElement(target, 'select[aria-label="Bin size"]')!.disabled;
        expect([chart().querySelectorAll('.density').length, size()]).toEqual([0, false]);
        const squares = chart().innerHTML;
        press('Hexes');
        expect(chart().innerHTML).not.toBe(squares);
        expect(location.search).toBe('?season=2026&shot_view=hexes');
        press('Zones');
        expect([size(), /lg \d+%/.test(chart().textContent!)]).toEqual([true, true]);
        press('Density');
        expect([chart().querySelectorAll('.density path').length, size()]).toEqual([DENSITY_LEVELS.length, false]);
        press('Makes and misses');
        const drawn = shots.map(dot).filter((x) => onDrawnCourt(x));
        expect(size()).toBe(true);
        expect([chart().querySelectorAll('.made circle').length, chart().querySelectorAll('.missed path').length]).toEqual([drawn.filter((x) => x.made).length, drawn.filter((x) => !x.made).length]);
        expect(target.textContent).toContain('Filled circles went in');
        // the drawing's own cleanup leaves the svg's name and words for a screen reader
        expect(chart().querySelector('desc')!.textContent).toMatch(/field goals made/);
        press('Squares');
        expect(chart().querySelector('desc')!.textContent).toMatch(/ft squares/);
        expect(location.search).toBe('?season=2026');
    });
    test('a menu the bar does not offer is left alone in the lineup form', () => {
        history.replaceState(null, '', '/nba/team/1610612751');
        const form = document.body.appendChild(document.createElement('form'));
        form.innerHTML = '<select name="shot_garbage"><option value="">a</option><option value="out" selected>b</option></select><select name="shot_vs"><option value="league">a</option><option value="season">b</option></select>';
        app = mount(ShotDashboard, { target, props: { shots, league, setup: { opponents: null, garbage: false, start: { ...DEFAULT_VIEW, vs: 'season' } }, subject: 'Brooklyn Nets 2025-26' } });
        flushSync();
        expect([...form.querySelectorAll('select')].map((x) => x.value)).toEqual(['out', 'season']);
        form.remove();
    });
    test('the filters cut the shots, the line counts them, and Reset puts them back', () => {
        history.replaceState(null, '', '/nba/team/1610612751');
        const form = document.body.appendChild(document.createElement('form'));
        form.innerHTML = '<select name="shot_garbage"><option value="">a</option><option value="out">b</option></select>';
        start();
        const all = line();
        expect(all).toContain(`${fmtInt(shootingLine(shots).makes)}/6,933 FG`);
        expect(all).not.toContain(' of ');
        choose('Garbage time', 'out');
        expect(line()).toContain('(6,588 of 6,933 shots)');
        expect(form.querySelector('select')!.value).toBe('out');
        choose('Opponent rank', 'def-1-10');
        const both = filterViewShots(shots, { ...DEFAULT_VIEW, opp: 'def-1-10', garbage: 'out' }, opponents);
        expect(line()).toContain(`(${fmtInt(both.length)} of 6,933 shots)`);
        expect(location.search).toBe('?shot_opp=def-1-10&shot_garbage=out');
        press('Reset');
        expect([line(), location.search, form.querySelector('select')!.value]).toEqual([all, '', '']);
    });
    test('against the full season every chart names the season, never the league', () => {
        history.replaceState(null, '', '/nba/team/1610612751');
        const asked: ShotViewState = { ...DEFAULT_VIEW, vs: 'season', garbage: 'only' };
        start(asked, false, nba);
        const kept = filterViewShots(shots, asked, opponents);
        const words = (vs: 'season' | 'league') => describeHex(buildShotView(kept, asked, vs === 'season' ? seasonContext(shots) : nba, undefined, null, vs === 'season' ? shots : undefined).hex, baselineOf(vs));
        // the numbers behind the words are his season's, then the league's
        expect(chart().querySelector('desc')!.textContent).toBe(words('season'));
        const said = [...target.querySelectorAll('svg')].map((s) => s.textContent!).join(' ');
        expect(said).toMatch(/full season/i);
        expect(said).not.toMatch(/league|\blg\b/i);
        choose('Compare with', 'league');
        expect(chart().querySelector('desc')!.textContent).toBe(words('league'));
        expect(words('league').replace(/league/gi, '')).not.toBe(words('season').replace(/the full season|full season/gi, ''));
        expect([...target.querySelectorAll('svg')].map((s) => s.textContent!).join(' ')).toMatch(/league/i);
    });
    test('no shots at all says so and draws nothing', () => {
        history.replaceState(null, '', '/nba/players/1');
        app = mount(ShotDashboard, { target, props: { shots: [], league, setup: { opponents: null, garbage: false, start: DEFAULT_VIEW }, subject: 'x', none: 'No games selected.' } });
        flushSync();
        expect(line()).toBe('No games selected.');
        expect(target.querySelectorAll('svg')).toHaveLength(0);
        expect(target.querySelector('select[aria-label="Opponent rank"], select[aria-label="Garbage time"]')).toBeNull();
    });
});

describe('the density chart', () => {
    test('nested contours: a higher level never covers more ground, and no shots draw none', () => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const undo = renderDensityChart(svg, shots.map(dot), { width: 500, blur: 12 });
        const area = [...svg.querySelectorAll('.density path')].map((p) => p.getAttribute('d')!.split('M').slice(1).reduce((sum, ring) => {
            const pts = ring.replace('Z', '').split('L').map((q) => q.split(',').map(Number));
            return sum + pts.reduce((a, [x, y], i) => a + x * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * y, 0) / 2;
        }, 0)).map(Math.abs);
        expect(area).toHaveLength(DENSITY_LEVELS.length);
        for (let i = 1; i < area.length; i++) expect(area[i]).toBeLessThan(area[i - 1]);
        expect(area[area.length - 1]).toBeGreaterThan(0);
        undo();
        expect(svg.childNodes).toHaveLength(0);
        renderDensityChart(svg, [], { width: 500, blur: 12 });
        expect(svg.querySelectorAll('.density')).toHaveLength(0);
    });
});

test("a game's shots: the garbage-time menu, the density and the zones on the filter bar", () => {
    history.replaceState(null, '', '/nba/game/1');
    const game = fx.garbage[0].game_id;
    const mine: FilterShot[] = shots.filter((s) => s.game_id === game).map((s) => ({ ...dot(s), period: 4, shooter: '', ast: false, kind: 'other', moves: [], zone: '', secs: null, ...(s.garbage ? { garbage: true as const } : {}) }));
    const late = mine.filter((s) => s.garbage);
    expect(late.length).toBeGreaterThan(0);
    app = mount(GameShotFilters, { target, props: {
        sides: [{ key: 'home', abbr: 'BKN', name: 'Brooklyn Nets', shots: mine, players: [] }], periods: [], zones: [], kinds: [], gameId: game, initial: NO_FILTERS,
        views: { list: ['shots', 'density', 'zones'], garbage: true, zones: league.hexIndex.zones, start: GAME_VIEW },
    } });
    flushSync();
    const said = () => target.querySelector('p[aria-live]')!.textContent;
    expect(said()).toBe(shotLine(mine));
    choose('Garbage time', 'only');
    expect(said()).toBe(shotLine(late));
    choose('Garbage time', 'out');
    expect(said()).toBe(shotLine(mine.filter((s) => !s.garbage)));
    press('Density');
    expect(chart().querySelectorAll('.density path')).toHaveLength(DENSITY_LEVELS.length);
    expect(location.search).toBe('?shot_view=density&shot_garbage=out');
    press('Zones');
    expect(chart().querySelector('desc')!.textContent).toMatch(/^By zone: .*league/);
    press('Clear');
    press('Makes and misses');
    expect([said(), location.search]).toEqual([shotLine(mine), '']);
});
