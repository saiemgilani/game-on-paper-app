/** Rivalries (/rivalries): every record, run and last game against a count in Python over all the schedule files (test/fixtures/README.md). */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import kept from '../src/static/cfb-rivalries.json';
import { rivalries, sortRivalries, type RivalryEntry, type RivalryScheduleRow } from '../src/utils/rivalries';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-rivalries.json.gz', import.meta.url))).toString()) as {
    season2026: RivalryScheduleRow[]; python: Record<string, [number, number, number | null, number, number | null]>;
};
const entries = kept.rivalries as unknown as RivalryEntry[];
const list = rivalries(entries, [{ season: 2026, rows: data.season2026 }], Date.parse('2026-12-24'));
const title = (r: { name: string | null; trophy: string | null }) => r.name ?? r.trophy ?? '';
const named = (name: string) => list.find((r) => r.name === name)!;

describe('rivalries', () => {
    test('every pair has the record, run and last season Python counts', () => {
        expect(list.length).toBeGreaterThan(130);
        for (const r of list) expect([r.wins, r.losses, r.holder ? Number(r.holder.id) : null, r.holder?.run ?? 0, r.last?.season ?? null], title(r)).toEqual(data.python[`${r.a}-${r.b}`]);
    });
    test('each has a name or a trophy, two different teams, and is listed once', () => {
        for (const r of list) { expect(title(r)).not.toBe(''); expect(r.a).not.toBe(r.b); expect(title(r)).not.toMatch(/[[\]{}|<>]/); }
        expect(new Set(list.map((r) => `${title(r)} ${r.a} ${r.b}`)).size).toBe(list.length);
    });
    test('known results: Michigan won The Game in 2021 to 2024, and the Iron Bowl began in 1893', () => {
        const game = entries.find((r) => r.name === 'The Game')!;
        const michigan = game.a === 130 ? 1 : 2;
        expect(game.games.filter(([s]) => s >= 2021 && s <= 2024).every((g) => g[michigan] > g[3 - michigan])).toBe(true);
        expect(named('Iron Bowl').first).toBe(1893);
    });
    test('a later season adds its games once, and an unplayed one is next', () => {
        const pair: RivalryEntry = { name: 'x', trophy: null, a: 9, b: 10, first: 1900, games: [[2025, 7, 3, 1]] };
        const row = { game_id: 2, start_date: '2026-11-28T17:00:00.000Z', completed: true, home_id: 10, away_id: 9, home_points: 3, away_points: 20 };
        const now = Date.parse('2026-11-01');
        const played = rivalries([pair], [{ season: 2026, rows: [row, { ...row, game_id: 3, start_date: '2026-11-29T01:00:00.000Z' }] }], now)[0];
        expect(played).toMatchObject({ wins: 2, losses: 0, holder: { id: '9', run: 2 }, last: { season: 2026, score: [20, 3] }, next: null });
        const unplayed = { ...row, completed: false, home_points: null, away_points: null };
        const again = { ...unplayed, game_id: 4, start_date: '2026-12-05T17:00:00.000Z' };
        const coming = (at: number) => rivalries([pair], [{ season: 2026, rows: [again, unplayed] }], at)[0];
        expect(coming(now)).toMatchObject({ wins: 1, next: { id: '2' } });
        // called off, and then both days are over
        expect(coming(Date.parse('2026-12-01')).next).toMatchObject({ id: '4' });
        expect(coming(Date.parse('2027-01-01')).next).toBeNull();
    });
    test('orders', () => {
        expect(sortRivalries(list, 'old', title)[0].first).toBe(Math.min(...list.map((r) => r.first ?? Infinity)));
        const run = sortRivalries(list, 'run', title).map((r) => r.holder?.run ?? 0);
        expect(run).toEqual([...run].sort((a, b) => b - a));
        const close = sortRivalries(list, 'close', title)[0];
        expect(close.wins + close.losses).toBeGreaterThanOrEqual(10);
        expect(Math.abs(close.wins - close.losses)).toBeLessThanOrEqual(1);
    });
});
