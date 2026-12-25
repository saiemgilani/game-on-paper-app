/** Game records (/records): the four lists against the same lists ranked in Python over every game (test/fixtures/README.md). */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { CROWD_FLOOR, POINTS_FLOOR, gameRecords, places, type RecordList, type RecordRow } from '../src/utils/gameRecords';

type Part = { rows: RecordRow[]; python: Record<RecordList['key'], [number, number][]> };
const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-game-records.json.gz', import.meta.url))).toString()) as Record<'regular' | 'bowls', Part>;

describe('game records', () => {
    for (const part of ['regular', 'bowls'] as const) test(`${part}: each list is the one Python ranks over every game`, () => {
        for (const l of gameRecords(data[part].rows)) expect(l.games.map((g) => [Number(g.id), g.value]), l.key).toEqual(data[part].python[l.key]);
    });
    test('no regular-season top ten comes near the floors the page reads through', () => {
        const last = Object.fromEntries(gameRecords(data.regular.rows).map((l) => [l.key, l.games.at(-1)!.value]));
        expect(last.points).toBeGreaterThan(POINTS_FLOOR);
        expect(last.margin).toBeGreaterThan(POINTS_FLOOR);
        expect(last.total / 2).toBeGreaterThan(POINTS_FLOOR);
        expect(last.crowd).toBeGreaterThan(CROWD_FLOOR);
    });
    test('games known from the record books are there', () => {
        const [, margin, , crowd] = gameRecords(data.regular.rows);
        expect(margin.games[0]).toMatchObject({ winner: { name: 'Michigan', points: 78 }, loser: { name: 'Rutgers', points: 0 }, season: 2016 });
        expect(crowd.games[0]).toMatchObject({ value: 156990, venue: 'Bristol Motor Speedway' });
    });
    test('a game listed twice counts once, and a rematch counts again', () => {
        const g = { ...data.bowls.rows.find((r) => r.completed)!, game_id: 1, start_date: '2012-11-24T18:00:00.000Z' };
        expect(gameRecords([g, { ...g, game_id: 2, start_date: '2012-11-25T00:00:00.000Z' }])[0].games).toHaveLength(1);
        expect(gameRecords([g, { ...g, game_id: 2, start_date: '2012-12-05T00:00:00.000Z' }])[0].games).toHaveLength(2);
    });
    test('a tie shares its place', () => {
        const g = gameRecords(data.bowls.rows)[1].games;
        expect(places(g.map((x, i) => ({ ...x, value: [9, 8, 8, 7][i] ?? 1 }))).slice(0, 4)).toEqual([1, 2, 2, 4]);
    });
});
