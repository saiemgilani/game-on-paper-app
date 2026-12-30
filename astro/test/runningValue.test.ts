import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { runningValue } from '../src/utils/runningValue';
import type { PlayerGameRow } from '../src/utils/players';

const games: PlayerGameRow[] = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url), 'utf8')).games.data;
const [first, second] = games;

test('the McCord season counts each appearance once, including the week-one bowl', () => {
    const real = runningValue(games)!;
    expect(real.points).toHaveLength(13);
    expect(real.points.at(-1)?.epa).toBe(games.at(-1)?.epa);
    expect(runningValue([...games, first].reverse())).toEqual(real);
});

test('a second credit or opponent cannot silently replace a played game', () => {
    for (const change of [{ epa: second.epa }, { opponent_id: second.opponent_id }]) {
        const conflict = { ...first, ...change };
        expect(runningValue([conflict, ...games])).toBeNull();
        expect(runningValue([...games, conflict])).toBeNull();
    }
});

test('the timeline uses kickoff instants and rejects invalid calendar dates', () => {
    for (const game_date of [20240907, { day: 7 }]) {
        const corrupted: PlayerGameRow = JSON.parse(JSON.stringify({ ...first, game_date }));
        expect(runningValue([corrupted, ...games.slice(1)])).toBeNull();
    }
    const earlier = { ...first, game_date: '2024-09-07T20:00:00+05:00' };
    expect(runningValue([second, earlier])!.points[0].epa).toBe(first.epa);
    expect(runningValue([{ ...first, game_date: '2024-09-31' }, ...games.slice(1)])).toBeNull();
});

test('a fractional play count cannot contribute game value', () => {
    expect(runningValue([{ ...first, plays: 0.5 }, ...games.slice(1)])).toEqual(runningValue(games.slice(1)));
});

test('a zero-value stretch draws a finite horizontal line', () => {
    const run = runningValue(games.map(g => ({ ...g, epa: 0 })))!;
    expect(Number.isFinite(run.zero)).toBe(true);
    expect(run.points.every(p => p.y === run.zero)).toBe(true);
    expect(run.line).not.toMatch(/NaN|Infinity/);
});
