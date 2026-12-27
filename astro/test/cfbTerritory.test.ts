/** The territory map (/territory): each step against a second simulation in Python (test/fixtures/README.md). */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { onMap } from '../src/utils/stadiums';
import { SQUARES, SQUARE_WIDTH, borderPath, squarePath, homeAreas, logoSpots, territory, type TerritoryGameRow, type TerritoryPlaceRow } from '../src/utils/territory';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-territory.json.gz', import.meta.url))).toString()) as {
    places: TerritoryPlaceRow[]; games: Record<string, TerritoryGameRow[]>;
    python: Record<string, { step: number | 'bowls'; captures: number; own: Record<string, number> }[]>;
    near: { lat: number; lon: number; team: string; margin: number }[];
};

describe('territory', () => {
    test.each(Object.keys(data.games))('every step of %s has the owners and captures Python gets', (season) => {
        const steps = data.python[season];
        expect(territory(data.games[season], data.places, null)!.steps).toEqual([0, ...steps.map((s) => s.step)]);
        for (const s of steps) {
            const board = territory(data.games[season], data.places, String(s.step))!;
            const own = Object.fromEntries(board.holders.flatMap((h) => h.areas.map((a) => [a.id, Number(h.id)])));
            expect(own, `${season} ${s.step}`).toEqual(s.own);
            expect(board.captures).toHaveLength(s.captures);
        }
    });
    test('the whole map is always held, once, and each change is against the step before', () => {
        for (const step of ['0', '5', 'bowls']) {
            const { holders } = territory(data.games['2025'], data.places, step)!;
            expect(holders.reduce((n, h) => n + h.squares.length, 0)).toBe(SQUARES.length);
            expect(new Set(holders.flatMap((h) => h.squares)).size).toBe(SQUARES.length);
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
    test('places go to the nearest stadium by great circle', () => {
        const ids = new Set(data.games['2026'].flatMap((g) => [String(g.home_id), String(g.away_id)]));
        const areas = homeAreas(data.places.filter((p) => ids.has(String(p.team_id))).map((p) => ({ id: String(p.team_id), lat: Number(p.latitude), lon: Number(p.longitude) })));
        const clear = data.near.filter((n) => n.margin > 0.08);
        expect(clear.length).toBeGreaterThan(8);
        for (const n of clear) {
            const at = onMap(n.lat, n.lon);
            const square = SQUARES.reduce((a, b) => (Math.hypot(b.x - at.x, b.y - at.y) < Math.hypot(a.x - at.x, a.y - at.y) ? b : a));
            expect([...areas].find(([, list]) => list.includes(square))![0], `${n.lat}, ${n.lon}`).toBe(n.team);
        }
        // Hawaii and Alaska
        expect(areas.get('62')!.every((h) => h.y > 500 && h.x < 370)).toBe(true);
        expect(areas.get('62')!.length).toBeGreaterThan(4);
        expect(SQUARES.filter((h) => h.x < 235 && h.y > 450).every((h) => areas.get('264')!.includes(h))).toBe(true);
    });
    test('draws each holding, the borders between two holders only, and a logo a connected piece', () => {
        const { holders } = territory(data.games['2025'], data.places, 'bowls')!;
        // a run of squares is one box: the boxes' widths add up to every square once
        const drawn = (d: string) => [...d.matchAll(/h([\d.]+)v/g)].reduce((n, m) => n + Number(m[1]) / SQUARE_WIDTH, 0);
        for (const h of holders) expect(drawn(squarePath(h.squares)), h.name).toBeCloseTo(h.squares.length, 1);
        expect(borderPath([{ ...holders[0], squares: [...SQUARES] }])).toBe('');
        const [a, b] = [{ row: 4, column: 10, x: 0, y: 0 }, { row: 4, column: 11, x: SQUARE_WIDTH, y: 0 }], far = { row: 9, column: 30, x: 300, y: 90 };
        expect(logoSpots([a, b, far], 1).map((s) => s.size)).toEqual([2, 1]);
        expect(logoSpots([a, b, far], 2)).toHaveLength(1);
        for (const h of holders) expect(logoSpots(h.squares, 1).reduce((n, s) => n + s.size, 0)).toBe(h.squares.length);
    });
});
