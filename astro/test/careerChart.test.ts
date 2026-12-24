// The career chart ('bball-career-chart', ACC-2026-0518) on three real careers, 2003-04 to 2025-26 (fixtures/README.md: career-chart-nba.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/career-chart-nba.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { retrieveCareer } from '../src/resources/careerChart';
import { careerLine, careerPlot, careerStats, parseAlign, parseStat, ticks, type Align } from '../src/utils/careerChart';

const LEBRON = '2544', CURRY = '201939', JOKIC = '203999', ALL = [LEBRON, CURRY, JOKIC];
const TABLES: Record<string, string> = { player_stats_advanced: 'advanced', player_stats_base: 'base', player_impact: 'impact' };
beforeEach(() => { sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => F[TABLES[table]].filter((r: any) => String(r.player_id) === q.player_id)); });
const lines = async (stat: string, align: Align) => { const m = parseStat(stat, true); return Promise.all(ALL.map(async (id) => careerLine(await retrieveCareer('nba', id, m), m, align))); };

describe('the lines', () => {
    test('a season, an age and a year in the league each put the same seasons in order', async () => {
        const [season, age, year] = await Promise.all((['season', 'age', 'year'] as const).map((a) => lines('ts', a)));
        expect([season[0].points[0].x, age[0].points[0].x, year[0].points[0].x]).toEqual([2004, 19, 1]);
        for (const set of [season, age, year]) for (const [i, l] of set.entries()) {
            expect(l.points.map((p) => p.value)).toEqual(season[i].points.map((p) => p.value));
            for (let k = 1; k < l.points.length; k++) expect(l.points[k].x).toBeGreaterThan(l.points[k - 1].x);
        }
        // the advanced table alone when the stat is its own
        expect(new Set(sdv.from.mock.calls.map((c) => c[1]))).toEqual(new Set(['player_stats_advanced']));
    });
    test('Curry\'s five games of 2019-20 are left off and counted, and his later years keep their number', async () => {
        const curry = (await lines('pts', 'year'))[1];
        expect(curry.short).toBe(1);
        expect(curry.points.some((p) => p.season === 2020)).toBe(false);
        expect(curry.points.find((p) => p.season === 2021)!.x).toBe(12);
        const raw = F.base.find((r: any) => r.player_id === 201939 && r.season === 2021);
        expect(curry.points.find((p) => p.season === 2021)!.value).toBeCloseTo((36 * raw.pts) / raw.min, 9);
    });
    test('impact beyond BPM is offered only to a viewer who has it; anything unknown is BPM by season', () => {
        expect(careerStats(false).map((m) => m.key)).not.toContain('rapm');
        expect(parseStat('rapm', false).key).toBe('bpm');
        expect(parseStat('rapm', true).key).toBe('rapm');
        expect(parseStat('nope', true).key).toBe('bpm');
        expect(parseAlign('nope')).toBe('season');
    });
});

describe('the drawing', () => {
    test('every point is inside the frame, and the ticks are round', async () => {
        const all = await lines('bpm', 'age');
        const plot = careerPlot(all)!;
        for (const p of all.flatMap((l) => l.points)) {
            expect(plot.x(p.x)).toBeGreaterThanOrEqual(plot.box.left); expect(plot.x(p.x)).toBeLessThanOrEqual(plot.box.right);
            expect(plot.y(p.value)).toBeGreaterThan(plot.box.top); expect(plot.y(p.value)).toBeLessThan(plot.box.bottom);
        }
        expect(ticks(-2.3, 14.2, 5)).toEqual([0, 5, 10]);
        expect(ticks(0.48, 0.71, 5)).toEqual([0.5, 0.55, 0.6, 0.65, 0.7]);
        expect(careerPlot([{ points: [] }])).toBeNull();
    });
    test('a line and a name for each, the numbers in a table, and a failed read says so', async () => {
        const container = await AstroContainer.create();
        const { default: CareerChart } = await import('../src/components/nba/CareerChart.astro');
        const names = new Map([[LEBRON, 'LeBron James'], [CURRY, 'Stephen Curry'], [JOKIC, 'Nikola Jokić']]);
        const props = { names, league: 'nba', href: '/nba/players/compare?ids=1' };
        const html = await container.renderToString(CareerChart, { props: { ...props, data: { metric: parseStat('bpm', true), align: 'age', stats: careerStats(true), lines: await lines('bpm', 'age') } } as any });
        expect(html.match(/data-career="/g)).toHaveLength(3);
        const key = html.slice(html.indexOf('id="career-legend"'), html.indexOf('</ul>'));
        for (const n of names.values()) expect(key).toContain(n);
        expect(html).toContain('1 shorter one is left off');
        expect(html).toMatch(/href=|value="\/nba\/players\/compare\?ids=1&amp;career=ts&amp;by=age#career-chart"/);
        expect(html).not.toContain('NaN');
        expect(await container.renderToString(CareerChart, { props: { ...props, data: null } as any })).toContain('temporarily unavailable');
    });
});
