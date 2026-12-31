// How offenses play (/styles, 'cfb-team-styles'), on the published 2025 rows of every FBS team and two others (test/fixtures/README.md,
// cfb-team-styles.json.gz), held to a second calculation in Python (`oracle`): there the pace model is one solved linear system.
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
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-team-styles.json.gz', import.meta.url))).toString()) as Record<string, any>;
type Team = { pace: number; rank: number; off: number; def: number; share: number[]; close: number[] };
const oracle = raw.oracle as { first: number; rest: number; teams: Record<string, Team> };
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        const at = `${table}:${query.season}`;
        if (feed.fail.includes(at)) throw new Error('down');
        return feed.empty.includes(at) ? [] : (DATA[table] ?? []).filter((r) => String(r.season) === query.season);
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { AXES, STYLE_MIN_GAMES, adjustPace, opponents, sortStyles, styleLabels, styleSort, styleView, teamStyles } = await import('../src/utils/teamStyles');
const { scatterLabels } = await import('../src/utils/scatterLabels');
const { prepareStyles } = await import('../src/routes/programBoards');
const { default: Page } = await import('../src/components/teamtools/TeamStyles.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);

const rowsOf = () => teamStyles(DATA.team_tendencies as any, DATA.team_summaries as any, DATA.schedule as any)!;

describe('the numbers', () => {
    test('agree with the second calculation for every team, and leave out the teams that are not FBS', async () => {
        const { board } = await prepareStyles(request('/styles?season=2025').astro);
        expect(board!.teams).toHaveLength(136);
        expect(Object.keys(oracle.teams)).toHaveLength(136);
        expect(board!.first).toBeCloseTo(oracle.first, 5);
        expect(board!.rest).toBeCloseTo(oracle.rest, 5);
        for (const t of board!.teams) {
            const o = oracle.teams[t.id];
            expect(t.pace.adjusted).toBeCloseTo(o.pace, 5);
            expect([t.pace.rank, t.script.off.rank, t.script.def.rank]).toEqual([o.rank, o.off, o.def]);
            AXES.forEach((a, k) => expect(t.style!.share[a]).toBeCloseTo(o.share[k], 5));
            expect(t.style!.close.map((c) => c.id)).toEqual(o.close);
            // a rank and the share of teams below it say the same thing where no value repeats
            AXES.forEach((a) => expect(t.style!.rank[a], `${t.id} ${a}`).toBeLessThanOrEqual(1 + (1 - t.style!.share[a]) * 135 + 1e-9));
        }
    });
    test('one style per FBS offense even on overlapping pages', () => {
        const [a] = DATA.team_tendencies;
        const render = (extra: Row) => teamStyles([...DATA.team_tendencies, extra] as any, DATA.team_summaries as any, DATA.schedule as any);
        expect(render({ ...a, pos_team_id: String(a.pos_team_id) })).toEqual(rowsOf());
        expect(render({ ...a, games: a.games + 1 })).toBeNull();
    });
    test('an incomplete aggregate withholds only the affected league average', () => {
        const [a, ...rest] = DATA.team_tendencies;
        const patch = (fields: Row) => teamStyles([{ ...a, ...fields }, ...rest] as any, DATA.team_summaries as any, DATA.schedule as any)!;
        expect(patch({ scripted_epa: null })).toMatchObject({ first: null, rest: rowsOf().rest });
        expect(patch({ non_scripted_plays: null })).toMatchObject({ first: rowsOf().first, rest: null });
        expect(patch({ pass_rate_neutral: a.pass_rate_neutral * 100 }).teams.find(t => t.id === a.pos_team_id)?.style).toBeNull();
    });
    test('identical pass shares and neutral tempos give finite centered coordinates', () => {
        const rows = DATA.team_tendencies.map(t => ({ ...t, pass_rate_neutral: 0.5, sec_per_play_neutral: 25, def_sec_per_play_neutral: 25 }));
        const board = teamStyles(rows as any, DATA.team_summaries as any, DATA.schedule as any)!;
        for (const t of board.teams) expect(t.style).toMatchObject({ x: 337, y: 197, share: { pace: 0.5, pass: 0.5 } });
    });
    test('a schedule row that repeats, or a game not played, is no second opponent', () => {
        const g = (home_id: number, away_id: number, start_date: string, completed = true) => ({ home_id, away_id, start_date, completed });
        const met = opponents([g(1, 2, '2025-09-06T16:00Z'), g(2, 1, '2025-09-06T19:00Z'), g(1, 2, '2025-12-06T16:00Z'), g(1, 99, '2025-09-13T16:00Z'), g(1, 3, '2025-09-20T16:00Z', false)], new Set([1, 2, 3]));
        expect([...met]).toEqual([[1, [2, 2, -1]], [2, [1, 1]], [3, []]]);
    });
    test('an offense that met slow defenses comes out faster, by less than those defenses are slow', () => {
        // 1 and 2 play alike; 1 met 3, whose opponents run slow, ten times, and 2 met 4, whose opponents run fast
        const adjusted = adjustPace([{ id: 1, off: 28, def: 28 }, { id: 2, off: 28, def: 28 }, { id: 3, off: 28, def: 32 }, { id: 4, off: 28, def: 24 }],
            new Map([[1, Array(10).fill(3)], [2, Array(10).fill(4)], [3, Array(10).fill(1)], [4, Array(10).fill(2)]]));
        expect(adjusted.get(1)!).toBeLessThan(28);
        expect(adjusted.get(1)!).toBeGreaterThan(24);
        expect(adjusted.get(1)! + adjusted.get(2)!).toBeCloseTo(56, 8);
    });
    test('a team short of games is named and ranked nowhere; too few teams is no season yet', () => {
        const [a, ...rest] = DATA.team_tendencies;
        const board = teamStyles([{ ...a, games: STYLE_MIN_GAMES - 1 }, ...rest] as any, DATA.team_summaries as any, DATA.schedule as any)!;
        expect(board.short).toEqual([DATA.team_summaries.find((t) => t.team_id === a.pos_team_id)!.pos_team]);
        expect(board.teams).toHaveLength(135);
        expect(teamStyles(DATA.team_tendencies.slice(0, 29) as any, DATA.team_summaries as any, DATA.schedule as any)).toBeNull();
    });
    test('a team without one of the five numbers keeps its row and has no style; nobody plays like it', () => {
        const [a, ...rest] = DATA.team_tendencies;
        const board = teamStyles([{ ...a, go_rate: null }, ...rest] as any, DATA.team_summaries as any, DATA.schedule as any)!;
        expect(board.teams.filter((t) => t.style === null).map((t) => t.id)).toEqual([a.pos_team_id]);
        expect(board.teams.some((t) => t.style?.close.some((c) => c.id === a.pos_team_id))).toBe(false);
        expect(sortStyles(board.teams, 'style', 'go').at(-1)!.id).toBe(a.pos_team_id);
    });
    test('labels are the outer quarters, the chart stays inside its axes, and the views fall back', () => {
        expect(styleLabels({ pace: 0.75, pass: 0.25, explosive: 0.5, success: 0.74, go: 1 })).toEqual(['Fast', 'Run first', 'Goes on fourth']);
        const { teams, chart } = rowsOf();
        for (const t of teams) {
            expect(t.style!.x).toBeGreaterThanOrEqual(chart!.left); expect(t.style!.x).toBeLessThanOrEqual(chart!.right);
            expect(t.style!.y).toBeGreaterThanOrEqual(chart!.top); expect(t.style!.y).toBeLessThanOrEqual(chart!.bottom);
        }
        const [fast, slow] = [sortStyles(teams, 'tempo', 'pace')[0], sortStyles(teams, 'tempo', 'pace').at(-1)!];
        expect(fast.style!.y).toBeLessThan(slow.style!.y);
        expect([styleView('nope'), styleView('tempo'), styleSort('tempo', 'go'), styleSort('style', 'go')]).toEqual(['script', 'tempo', 'pace', 'go']);
        expect(sortStyles(teams, 'script', 'def')[0].script.def.rank).toBe(1);
        expect(scatterLabels([{ id: 1, text: 'AAA', x: 100, y: 100 }, { id: 2, text: 'BBB', x: 110, y: 105 }, { id: 3, text: 'CCC', x: 620, y: 100 }], 626).map((l) => [l.id, l.end])).toEqual([[1, false], [3, true]]);
    });
});

describe('the page', () => {
    test.each([['script', 'All 136 offenses together: +0.060 EPA a play on opening drives, +0.053 on the others.'], ['tempo', '#1 is the fastest'], ['style', 'Fastest: Florida Atlantic. Slowest: Army. Passes most: Maryland. Runs most: Army.']] as const)('%s: every team, whole text, held', async (view, says) => {
        const path = `/styles?view=${view}&season=2025`, { astro, cache } = request(path);
        const page = await html(await prepareStyles(astro), path);
        expect(page.match(/<tr data-team=/g)).toHaveLength(136);
        const text = shown(page);
        expect(text).toContain(says);
        expect(text).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
        expect(text).not.toMatch(/[\d%]#\d/);
        expect(page.includes('id="styles-chart"')).toBe(view === 'style');
        // the fastest team's row: five numbers, each with its rank
        if (view === 'style') expect(page.match(/<tr data-team="2226">[\s\S]*?<\/tr>/)![0].match(/#\d+/g)).toHaveLength(5);
        expect(held(cache)).toBe(true);
    });
    test('the menus keep what they do not change', async () => {
        const path = '/styles?view=tempo&season=2025&sort=plays';
        const page = (await html(await prepareStyles(request(path).astro), path)).replaceAll('&amp;', '&').replaceAll('&#38;', '&');
        expect(page).toContain('<option value="/styles?view=tempo&season=2025&sort=plays" selected');
        expect(page).toContain('<option value="/styles?view=style&season=2025"');
        expect(page).toContain('<option value="/styles?view=tempo&sort=plays"');
    });
    test.each([['fail', 'team_tendencies:2025', 'unavailable'], ['empty', 'schedule:2025', 'unavailable'], ['empty', 'team_summaries:2025', 'unavailable']] as const)('%s %s is %s and not held', async (how, table, notice) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed[how] = [table];
        const { astro, cache } = request('/styles?season=2025');
        const page = await html(await prepareStyles(astro), '/styles');
        expect(page).toContain(`id="styles-${notice}"`);
        expect(astro.response.status).toBe(503);
        expect(held(cache)).toBe(false);
    });
    test('a season whose schedule alone is out has not started', async () => {
        feed.empty = ['team_tendencies:2025', 'team_summaries:2025'];
        const { astro, cache } = request('/styles?season=2025');
        expect(await html(await prepareStyles(astro), '/styles')).toContain('id="styles-empty"');
        expect(held(cache)).toBe(false);
    });
});

test('once Plus opened, a reader without it gets five teams of the default view and no chart', async () => {
    const r = request('/styles?season=2025&view=tempo&sort=runs');
    r.astro.locals = { ...PLUS_OPEN };
    const props = await prepareStyles(r.astro), h = await html(props, '/styles?season=2025&view=tempo&sort=runs');
    const whole = await html(await prepareStyles(request('/styles?season=2025').astro), '/styles?season=2025');
    checkFreePart(h, whole, 'styles-plus', 'styles-table');
    expect(h).not.toContain('id="styles-chart"');
    expect(held(r.cache)).toBe(true);
});
