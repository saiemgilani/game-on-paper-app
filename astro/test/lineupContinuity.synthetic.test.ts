import { expect, test } from 'vitest';
import { finderBoard, parsePicks } from '../src/utils/lineupFinder';
import { minutesLines } from '../src/utils/minutesLines';
import { syntheticRotation } from './helpers/syntheticRotation';

test('each set of five on/off choices opens exactly its own lineup and no other game', () => {
    const { picks, roster, rows } = syntheticRotation();
    const selected = new Set(['42']);
    const all = [...rows, { ...rows[0], game_id: '43', pts: 500 }];
    for (const ids of [picks, [...picks].reverse()]) {
        const query = new URLSearchParams({ players: ids.join(',') });
        const selectedIds = parsePicks(query.get('players'), roster);
        for (let turn = 0; turn < 32; turn++) {
            const bits = turn.toString(2).padStart(5, '0');
            const key = ids === picks ? bits : [...bits].reverse().join('');
            const board = finderBoard(all, selectedIds, selected, [], key);
            expect(board.open).toBe(key);
            expect(board.combos).toHaveLength(32);
            expect(board.fives).toHaveLength(1);
            expect(board.fives[0]).toMatchObject({ id: rows[turn].lineup_id, minutes: 1.5, pts: 2, oppPts: 1 });
        }
    }
});

test('full-game player totals agree with the finder, and every minute ends at its wall margin', () => {
    const { pack, rows, picks, cells } = syntheticRotation();
    const whole = minutesLines(pack, 0, 47);
    const board = finderBoard(rows, picks, new Set(['42']), [], null);
    expect(board.combos.reduce((total, row) => total + row.minutes, 0)).toBe(48);
    for (const side of ['home', 'away']) {
        const lines = whole.filter(l => pack.players[l.player].side === side);
        const points = board.combos.reduce((total, row) => total + (side === 'home' ? row.pts : row.oppPts), 0);
        expect(points).toBe(side === 'home' ? 64 : 32);
        expect(lines.reduce((total, l) => total + l.pts, 0)).toBe(points);
        expect(lines.reduce((total, l) => total + l.seconds!, 0)).toBe(48 * 60 * 5);
    }
    let margin = 0;
    for (let i = 0; i < cells.length; i++) {
        const lines = minutesLines(pack, i, i);
        expect(lines.reduce((total, l) => total + l.seconds!, 0)).toBe(60 * 10);
        for (const l of lines) margin += pack.players[l.player].side === 'home' ? l.pts : -l.pts;
        expect(margin).toBe(cells[i]);
    }
});


test('a substitution splits a minute without double counting the basket at its boundary', () => {
    const { pack, stints, scores } = syntheticRotation();
    const away = minutesLines(pack, 1, 1).filter(l => pack.players[l.player].side === 'away');
    const home = minutesLines(pack, 1, 1).filter(l => pack.players[l.player].side === 'home');
    expect(away).toHaveLength(5);
    expect(home.map(l => l.seconds).sort()).toEqual([30, 30, 60, 60, 60, 60]);
    expect(home.reduce((n, l) => n + l.pts, 0)).toBe(2);
    expect(scores.filter(([m]) => m === 1)).toEqual([[1, 90, 1, 2], [1, 102, 0, 1]]);
    for (const line of minutesLines(pack, 0, 47)) {
        const player = pack.players[line.player];
        if (player.side !== 'home') continue;
        const time = stints.filter(s => s.player_id === player.id).reduce((n, s) => n + s.clock_in - s.clock_out, 0);
        expect(time).toBe(24 * 60);
        expect(line.seconds).toBe(time);
    }
});
