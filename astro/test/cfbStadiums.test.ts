/** Stadiums (/stadiums): the crowds against a second calculation in Python (test/fixtures/README.md), and the map against known places. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import outline from '../src/static/us-states.json';
import { onMap, sortStadiums, stadiums, type HomeGameRow, type StadiumRow } from '../src/utils/stadiums';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-stadiums.json.gz', import.meta.url))).toString()) as {
    rows: StadiumRow[]; games: HomeGameRow[]; python: Record<string, { crowd: number | null; same: boolean }>;
};
const list = stadiums(data.rows, data.games);
const team = (name: string) => list.find((s) => s.name === name)!;

describe('stadiums', () => {
    test('every FBS team has one, with the average crowd Python gets', () => {
        expect(list).toHaveLength(138);
        for (const s of list) expect(s.crowd ?? -1, s.name).toBeCloseTo(data.python[s.id].crowd ?? -1, 6);
    });
    test('a team that moved is named with its new field and none of the old one\'s numbers', () => {
        const moved = list.filter((s) => !data.python[s.id].same);
        expect(moved.map((s) => [s.name, s.stadium, s.capacity, s.opened, s.feet, s.full])).toEqual([['Northwestern', 'Ryan Field', null, null, null, null]]);
    });
    test('elevation is in feet and names drop our table\'s brackets', () => {
        expect(Math.round(team('Wyoming').feet!)).toBe(7218);
        expect(team('LSU').stadium).toBe('Tiger Stadium');
        expect(list.some((s) => s.stadium.includes('('))).toBe(false);
    });
    test('orders best first, and a missing number last', () => {
        expect(sortStadiums(list, 'capacity')[0].name).toBe('Michigan');
        expect(sortStadiums(list, 'opened')[0].name).toBe('Georgia Tech');
        expect(sortStadiums(list, 'capacity').at(-1)!.name).toBe('Northwestern');
    });
    test('a repeated, unfinished or neutral game does not count', () => {
        const row = data.rows[0], g = { game_id: 1, completed: true, neutral_site: false, home_id: row.team_id, venue_id: row.venue_id, venue: 'x', attendance: 100 };
        const crowd = stadiums([row], [g, g, { ...g, game_id: 2, attendance: 300 }, { ...g, game_id: 3, neutral_site: true, attendance: 9 }, { ...g, game_id: 4, completed: false, attendance: 9 }, { ...g, game_id: 5, attendance: 0 }])[0].crowd;
        expect(crowd).toBe(200);
    });
    test('the projection puts the four corners where the state borders meet, and everything on the canvas', () => {
        const corner = onMap(36.99908, -109.04523);
        const points = [...outline.path.matchAll(/([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
        expect(Math.min(...points.map(([x, y]) => Math.hypot(x - corner.x, y - corner.y)))).toBeLessThan(1);
        for (const s of list) expect(s.x > 0 && s.x < outline.width && s.y > 0 && s.y < outline.height, s.name).toBe(true);
    });
});
