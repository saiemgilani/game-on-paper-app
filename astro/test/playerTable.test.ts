// The build-your-own player table ('bball-player-table', ACC-2026-0512) on the NBA's real 2024-25 and 2025-26 seasons (fixtures/README.md: player-table-nba.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/player-table-nba.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { heightLabel, METRICS, parseSeasons, parseTableControls, playerTable, type SeasonTables, type TableControls } from '../src/utils/playerTable';
import { bballOnly } from './helpers/flags';

const T = (season: number): SeasonTables => ({ zones: [], roles: [], ...F[season], season });
const controls = (q: string): TableControls => parseTableControls(new URLSearchParams(q), 'nba', false);
const rows = (q: string, seasons = [2026]) => playerTable(seasons.map(T), controls(q), 'nba');
const TABLES: Record<string, string> = { player_stats_advanced: 'advanced', player_stats_base: 'base', player_shot_zones: 'zones', player_impact: 'impact', player_play_styles: 'roles', player_bio: 'bio' };
beforeEach(() => { sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => F[q.season]?.[TABLES[table]] ?? []); });

describe('the numbers', () => {
    test('per 36 is a season total over its minutes; the floor is the season\'s minutes', () => {
        const maxey = rows('stats=pts,ts&min=1500').find((r) => r.name === 'Tyrese Maxey')!;
        const raw = F[2026].base.find((r: any) => r.player_id === maxey.id);
        expect(maxey.cells.pts.value).toBeCloseTo((36 * raw.pts) / raw.min, 9);
        expect(maxey.minutes / raw.min).toBeCloseTo(1, 2); // the advanced table's minutes a game times games, against the total
        expect(rows('min=1500').every((r) => r.minutes >= 1500)).toBe(true);
        expect(rows('min=0').length).toBe(582);
    });
    test('a traded player\'s shot zones are added over his teams', () => {
        const teams = new Map<number, any[]>();
        for (const z of F[2026].zones) teams.set(z.player_id, [...(teams.get(z.player_id) ?? []), z]);
        const [id, two] = [...teams].find(([, z]) => z.length === 2 && z.every((r) => r.rim_fga > 20))!;
        const row = rows('stats=rim,rimr&min=0').find((r) => r.id === id)!;
        const sum = (k: string) => two.reduce((n, r) => n + r[k], 0);
        expect(row.cells.rim.value).toBeCloseTo(sum('rim_fgm') / sum('rim_fga'), 9);
        expect(row.cells.rimr.value).toBeCloseTo(sum('rim_fga') / sum('fga'), 9);
    });
    test('percentiles run 0 to 100 and z-scores average zero, turned round where less is better', () => {
        const all = rows('stats=pts,tov&min=1000&show=pct');
        for (const k of ['pts', 'tov']) {
            const cells = all.map((r) => r.cells[k]);
            expect(Math.max(...cells.map((c) => c.pct!))).toBeCloseTo(100, 9);
            expect(Math.min(...cells.map((c) => c.pct!))).toBeCloseTo(0, 9);
            expect(cells.reduce((n, c) => n + c.z!, 0) / cells.length).toBeCloseTo(0, 9);
        }
        const careful = [...all].sort((a, b) => a.cells.tov.value! - b.cells.tov.value!)[0];
        expect(careful.cells.tov.pct).toBeCloseTo(100, 9);
        expect(careful.cells.tov.z!).toBeGreaterThan(1);
    });
});

describe('the filters and the order', () => {
    test('team, age, height and role narrow the list and leave the percentiles alone', () => {
        const all = new Map(rows('stats=pts&min=500').map((r) => [r.id, r.cells.pts.pct]));
        for (const q of ['team=BOS', 'age=u23', 'height=big', 'role=primary ball handler']) {
            const some = rows(`stats=pts&min=500&${q}`);
            expect(some.length, q).toBeGreaterThan(5);
            expect(some.length, q).toBeLessThan(all.size);
            for (const r of some) expect(r.cells.pts.pct).toBe(all.get(r.id));
        }
        // every age and height is in exactly one band
        for (const [key, bands] of [['age', ['u23', '23-26', '27-30', '31+']], ['height', ['small', 'wing', 'forward', 'big']]] as const) expect(bands.reduce((n, b) => n + rows(`min=500&${key}=${encodeURIComponent(b)}`).length, 0), key).toBe(all.size);
    });
    test('two seasons in one table, each against its own season; a sort either way', () => {
        const both = rows('stats=pts&min=1000', [2026, 2025]);
        expect(new Set(both.map((r) => r.season))).toEqual(new Set([2026, 2025]));
        for (let i = 1; i < both.length; i++) expect(both[i - 1].cells.pts.value!).toBeGreaterThanOrEqual(both[i].cells.pts.value!);
        expect(both.filter((r) => r.cells.pts.pct === 100)).toHaveLength(2);
        const least = rows('stats=fg3&min=250&dir=asc');
        expect(least[0].cells.fg3.value).toBe(Math.min(...least.map((r) => r.cells.fg3.value ?? 9)));
    });
    test('the change from last season: this one minus that one, only for players past the floor in both', () => {
        const c = controls('stats=pts,tov&min=1000&show=change'), both = playerTable([T(2026)], c, 'nba', [T(2025)]);
        const now = new Map(rows('stats=pts,tov&min=1000').map((r) => [r.id, r])), then = new Map(rows('stats=pts,tov&min=1000', [2025]).map((r) => [r.id, r]));
        expect(both.map((r) => r.id).sort()).toEqual([...now.keys()].filter((id) => then.has(id)).sort());
        for (const r of both) expect(r.cells.pts.value).toBeCloseTo(now.get(r.id)!.cells.pts.value! - then.get(r.id)!.cells.pts.value!, 9);
        expect(both[0].cells.pts.pct).toBeCloseTo(100, 9); // the biggest riser leads
        const calmer = [...both].sort((a, b) => a.cells.tov.value! - b.cells.tov.value!)[0];
        expect(calmer.cells.tov.pct).toBeCloseTo(100, 9); // fewer turnovers is the better change
        expect(playerTable([T(2025)], c, 'nba', [])).toEqual([]); // no season before it
    });
    test('the address: unknown stats and seasons are dropped, with the defaults when none is left', () => {
        expect(controls('stats=pts,nope,pts,ts').metrics).toEqual(['pts', 'ts']);
        expect(controls(`stats=${METRICS.map((m) => m.key).join(',')}`).metrics).toHaveLength(10);
        expect(controls('stats=pts,ts&sort=bpm').sort).toBe('pts');
        expect(parseSeasons('2024,2026,1899,2025,2023', [2023, 2024, 2025, 2026])).toEqual([2026, 2025, 2024]);
        expect(parseSeasons(null, [2025, 2026])).toEqual([2026]);
        expect([heightLabel('small', 'nba'), heightLabel('wing', 'nba'), heightLabel('big', 'wnba')]).toEqual(['Under 6\'4"', '6\'4" to 6\'6"', '6\'4" and up']);
    });
});

describe('/nba/players/table', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (query = '', over: Record<string, boolean> = {}) => {
        const { default: Page } = await import('../src/pages/nba/players/table.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/players/table${query}`), locals: { preview: true, flagOverrides: { ...bballOnly('bball-player-table'), ...over } } as any });
    };
    const asked = () => sdv.from.mock.calls.map((c) => c[1]);
    test('only the tables the stats need are read, and only their columns', async () => {
        const html = await (await page('?seasons=2026&stats=ts,usg&min=1000')).text();
        expect(asked().sort()).toEqual(['player_play_styles', 'player_stats_advanced']);
        expect(sdv.from.mock.calls.find((c) => c[1] === 'player_stats_advanced')![2].select).toBe('player_id,player_name,team_abbreviation,age,gp,min,ts_pct,usg_pct');
        expect(html.match(/data-player="/g)).toHaveLength(100);
        expect(html).toContain('first 100 shown');
        expect(html).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    });
    test('?show=change reads the season before too', async () => {
        const html = await (await page('?seasons=2026&stats=ts&min=1000&show=change')).text();
        expect(sdv.from.mock.calls.filter((k) => k[1] === 'player_stats_advanced').map((k) => k[2].season).sort()).toEqual(['2025', '2026']);
        expect(html).toContain('A change needs those minutes in both seasons');
        expect(html).toMatch(/>[+-]\d+\.\d<\/td>/);
    });
    test('?format=csv is every row, a number to a cell', async () => {
        const res = await page('?seasons=2026&stats=pts,bpm&min=1000&format=csv');
        expect(res.headers.get('content-type')).toContain('text/csv');
        expect(res.headers.get('content-disposition')).toContain('nba-players-2026.csv');
        const lines = (await res.text()).trim().split('\r\n');
        expect(lines[0]).toBe('player_id,player,team,season,minutes,PTS,BPM');
        expect(lines).toHaveLength(rows('min=1000').length + 1);
    });
    test('without Plus once it launches, the card and no read; a failed read, the 503', async () => {
        expect(await (await page('', { 'gop-plus': true })).text()).not.toContain('id="player-table-board"');
        expect(sdv.from).not.toHaveBeenCalled();
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
});
