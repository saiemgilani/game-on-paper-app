/** The territory map (/territory): each step against a second simulation in Python (test/fixtures/README.md). */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';
import { checkFreePart, tableRows } from './helpers/plusLock';
import { withoutRoot } from './helpers/astroRoot';
import Territory from '../src/components/teamtools/Territory.astro';
import { homeAreas, logoSpots, mapPaths, territory, usMap, type Holder, type TerritoryGameRow, type TerritoryPlaceRow } from '../src/utils/territory';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-territory.json.gz', import.meta.url))).toString()) as {
    places: TerritoryPlaceRow[]; games: Record<string, TerritoryGameRow[]>;
    python: Record<string, { step: number | 'bowls'; captures: number; own: Record<string, number>; land: Record<string, number> }[]>;
    /** each county's 2026 team, and by how many miles its stadium is nearer than the next one */
    home: [fips: string, team: string, lead: number][];
};
const { counties, borders, land, width, height } = usMap();

describe('territory', () => {
    test.each(Object.keys(data.games))('every step of %s has the owners, land and captures Python gets', (season) => {
        const steps = data.python[season];
        expect(territory(data.games[season], data.places, null)!.steps).toEqual([0, ...steps.map((s) => s.step)]);
        for (const s of steps) {
            const board = territory(data.games[season], data.places, String(s.step))!;
            const own = Object.fromEntries(board.holders.flatMap((h) => h.areas.map((a) => [a.id, Number(h.id)])));
            expect(own, `${season} ${s.step}`).toEqual(s.own);
            expect(board.captures).toHaveLength(s.captures);
            // one county, Choctaw in Oklahoma, is as near to one stadium as to another: 0.0003 of the map
            for (const h of board.holders) expect(Math.abs(h.share - s.land[h.id]), `${season} ${s.step} ${h.name}`).toBeLessThan(0.0005);
        }
    });
    test('the whole map is always held, once, and each change is against the step before', () => {
        for (const step of ['0', '5', 'bowls']) {
            const { holders } = territory(data.games['2025'], data.places, step)!;
            expect(holders.reduce((n, h) => n + h.counties.length, 0)).toBe(counties.length);
            expect(new Set(holders.flatMap((h) => h.counties)).size).toBe(counties.length);
            expect(holders.reduce((n, h) => n + h.share, 0)).toBeCloseTo(1, 9);
        }
        const [before, after] = ['4', '5'].map((s) => new Map(territory(data.games['2025'], data.places, s)!.holders.map((h) => [h.id, h])));
        for (const [id, h] of after) expect(h.change, h.name).toBeCloseTo(h.share - (before.get(id)?.share ?? 0), 12);
    });
    test('before the first game each team holds its own area', () => {
        const board = territory(data.games['2026'], data.places, '0')!;
        expect(board.holders).toHaveLength(138);
        expect(board.holders.every((h) => h.areas.length === 1 && h.areas[0].id === h.id && h.change === 0)).toBe(true);
        expect(board.captures).toEqual([]);
    });
    test('an unknown step is the newest, and a season without a schedule has no board', () => {
        expect(territory(data.games['2025'], data.places, 'x')!.step).toBe('bowls');
        expect(territory([], data.places, null)).toBeNull();
        expect(() => territory(data.games['2025'], data.places.slice(1), null)).toThrow('no stadium');
    });
    test('bowls still to play are said so; one canceled years ago is not', () => {
        expect(territory(data.games['2025'], data.places, null)!.bowlsLeft).toBe(false);
        const games = data.games['2025'], final = games.filter((g) => g.season_type_id === 3).toSorted((a, b) => Date.parse(a.start_date!) - Date.parse(b.start_date!)).at(-1)!;
        expect(territory(games.map((g) => (g === final ? { ...g, completed: false } : g)), data.places, null)!.bowlsLeft).toBe(true);
        const early = games.find((g) => g.season_type_id === 3 && g !== final)!;
        expect(territory(games.map((g) => (g === early ? { ...g, completed: false } : g)), data.places, null)!.bowlsLeft).toBe(false);
    });
    test('the map is the 3,142 counties of 2017, by their five digits', () => {
        expect(counties).toHaveLength(3142);
        expect(new Set(counties.map((c) => c.fips)).size).toBe(3142);
        expect(counties.every((c) => /^\d{5}$/.test(c.fips) && c.area > 0 && c.x > 0 && c.x < width && c.y > 0 && c.y < height)).toBe(true);
        // Autauga, Alabama keeps its zero, and Connecticut its eight counties, not the nine planning regions of 2022
        expect(counties[0].fips).toBe('01001');
        expect(counties.filter((c) => c.fips.startsWith('09')).map((c) => c.fips)).toEqual(['09001', '09003', '09005', '09007', '09009', '09011', '09013', '09015']);
    });
    test('each county goes to the nearest stadium by great circle', () => {
        const ids = new Set(data.games['2026'].flatMap((g) => [String(g.home_id), String(g.away_id)]));
        const areas = homeAreas(data.places.filter((p) => ids.has(String(p.team_id))).map((p) => ({ id: String(p.team_id), lat: Number(p.latitude), lon: Number(p.longitude) })));
        const home = new Map([...areas].flatMap(([id, list]) => list.map((n) => [counties[n].fips, id])));
        expect(data.home.map(([fips]) => fips)).toEqual(counties.map((c) => c.fips));
        const other = data.home.filter(([fips, team]) => home.get(fips) !== team);
        expect(other.every(([, , lead]) => lead < 0.05), JSON.stringify(other)).toBe(true);
        expect(other.length).toBeLessThan(2);
        // Hawaii and Alaska
        for (const [state, team] of [['15', '62'], ['02', '264']]) expect(new Set(data.home.filter(([fips]) => fips.startsWith(state)).map(([fips]) => home.get(fips)))).toEqual(new Set([team]));
    });
    test('draws each holding as closed outlines of its own land, and the state lines inside it', () => {
        // the area inside a path of whole relative steps, and whether each of its outlines ends where it starts
        const outline = (d: string) => {
            let area = 0, closed = true;
            for (const [, x0, y0, steps] of d.matchAll(/M(\d+) (\d+)l([-\d ]+)/g)) {
                const n = steps.match(/-?\d+/g)!.map(Number);
                let x = Number(x0), y = Number(y0);
                for (let i = 0; i < n.length; i += 2) { area += (x * (y + n[i + 1]) - (x + n[i]) * y) / 2; x += n[i]; y += n[i + 1]; }
                closed &&= x === Number(x0) && y === Number(y0);
            }
            return { area: Math.abs(area), closed };
        };
        for (const step of ['0', '5', 'bowls']) {
            const { holders } = territory(data.games['2025'], data.places, step)!, paths = mapPaths(holders);
            expect([...paths.land.keys()]).toEqual(holders.map((h) => h.id));
            for (const h of holders) {
                const { area, closed } = outline(paths.land.get(h.id)!);
                expect(closed, h.name).toBe(true);
                // lines are drawn to the whole unit, so a small holding is off by more of itself
                expect(Math.abs(area - h.share * land), h.name).toBeLessThan(40 + 0.02 * h.share * land);
            }
        }
        // one holder of everything: the coast, and every state line
        const all = { id: '1', counties: counties.map((_, n) => n) } as Holder, { land: whole, states } = mapPaths([all]);
        const lines = (d: string) => d.match(/-?\d+/g)!.length / 2 - d.match(/M/g)!.length, count = (list: typeof borders) => list.reduce((n, b) => n + b.along.steps.length / 2, 0);
        const st = (n: number) => counties[n].fips.slice(0, 2);
        expect(lines(whole.get('1')!)).toBe(count(borders.filter((b) => b.a < 0 || b.b < 0)));
        expect(lines(states)).toBe(count(borders.filter((b) => b.a >= 0 && b.b >= 0 && st(b.a) !== st(b.b))));
    });
    test('a logo a connected piece that is large enough', () => {
        const place = (fips: string) => counties.findIndex((c) => c.fips === fips), share = (n: number) => counties[n].area / land;
        // Harris and Fort Bend, Texas touch; King, Washington is far away
        const [harris, bend, king] = ['48201', '48157', '53033'].map(place), spots = logoSpots([harris, bend, king], 0);
        expect(spots.map((s) => s.share)).toEqual([expect.closeTo(share(harris) + share(bend), 12), expect.closeTo(share(king), 12)]);
        expect(spots[1]).toMatchObject({ x: counties[king].x, y: counties[king].y });
        expect(logoSpots([harris, bend, king], share(king) + 1e-9)).toHaveLength(1);
        // no bridges between Hawaii's islands, but one logo
        expect(logoSpots(counties.flatMap((c, n) => (c.fips.startsWith('15') ? [n] : [])), 0)).toHaveLength(1);
        // in the middle of it: Kansas is close to a rectangle
        const kansas = counties.flatMap((c, n) => (c.fips.startsWith('20') ? [n] : [])), [spot] = logoSpots(kansas, 0);
        const half = (side: 'x' | 'y') => { const on = kansas.map((n) => counties[n][side]); return (Math.min(...on) + Math.max(...on)) / 2; };
        expect(Math.hypot(spot.x - half('x'), spot.y - half('y'))).toBeLessThan(10);
        const { holders } = territory(data.games['2025'], data.places, 'bowls')!;
        for (const h of holders) expect(logoSpots(h.counties, 0).reduce((n, s) => n + s.share, 0)).toBeCloseTo(h.share, 9);
    });
});

describe('the page', () => {
    const page = async (board: unknown, locked = false) => (await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) })).renderToString(Territory as any, {
        props: { season: 2025, seasons: [2026, 2025], board, locked } as any, request: new Request('https://gameonpaper.com/territory?season=2025'), locals: { league: 'cfb' } as any,
    });
    test('draws every holding, and says so when there is no map to draw', async () => {
        const board = territory(data.games['2025'], data.places, '5')!;
        const map = withoutRoot(await page(board)).split('id="territory-map"')[1].split('</svg>')[0];
        expect(map.match(/<title>/g)).toHaveLength(board.holders.length);
        expect(map).not.toMatch(/undefined|NaN|d=""/);
        const failed = await page(null), early = await page(undefined);
        expect(failed).toContain('The map is unavailable right now.');
        expect(early).toContain('The 2025 schedule is not out yet.');
        for (const html of [failed, early]) expect(html).not.toContain('id="territory-map"');
    }, 60_000);
    test('once Plus opened, a reader without it: the whole map and the ten teams with the most of it', async () => {
        const board = territory(data.games['2025'], data.places, null)!, free = await page(board, true), whole = await page(board);
        checkFreePart(free, whole, 'territory-plus');
        const map = (h: string) => withoutRoot(h).split('id="territory-map"')[1].split('</svg>')[0];
        expect(map(free)).toBe(map(whole));
        expect(tableRows(free, 'territory-holders')).toEqual(tableRows(whole, 'territory-holders').slice(0, 10));
        expect(whole).toContain('id="territory-captures"');
        expect(free).not.toMatch(/id="territory-(captures|week|next|previous)"/);
    }, 60_000);
    test('the map\'s logos are low priority, and no file is smaller than its logo on a 2x screen', async () => {
        const map = withoutRoot(await page(territory(data.games['2025'], data.places, '0')!)).split('id="territory-map"')[1].split('<section')[0];
        const spots = [...map.matchAll(/width: ([\d.]+)%"[^>]*>\s*<picture[^>]*>(.*?)<\/picture>/gs)].map((m) => ({ width: Number(m[1]), html: m[2] }));
        expect(spots.length).toBeGreaterThan(100);
        expect(spots.filter((s) => !s.html.includes('fetchpriority="low"'))).toEqual([]);
        const files = spots.flatMap((s) => [...s.html.matchAll(/[?&;]w=(\d+)/g)].map((m) => ({ drawn: s.width * 18, file: Number(m[1]) }))); // at 900px, two pixels a point
        expect(files.length).toBeGreaterThan(200);
        expect(files.filter((f) => f.file < f.drawn)).toEqual([]);
        expect(files.filter((f) => f.file === 60).length).toBeGreaterThan(files.length / 2);
    }, 60_000);
});
