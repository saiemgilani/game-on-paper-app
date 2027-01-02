import type { UsedRow } from '../../src/utils/lineupFinder';
import { MINUTES_STATS, type MinutesPack } from '../../src/utils/minutesLines';
import type { StintRow } from '../../src/utils/rotationMinutes';

// Each of five starters has a different substitute. In 48 minutes we see all
// 32 combinations once, including substitutions in the middle of a minute.
export function syntheticRotation() {
    const roster = Array.from({ length: 15 }, (_, i) => String(i + 1));
    const picks = roster.slice(0, 5);
    const pack: MinutesPack = {
        players: roster.map((id, i) => ({
            id, side: i < 10 ? 'home' : 'away', name: 'Player ' + id, short: id, position: null,
        })),
        minutes: Array.from({ length: 48 }, (_, i) => ({
            period: Math.floor(i / 12) + 1, from: 720 - 60 * (i % 12), to: 660 - 60 * (i % 12),
        })),
        counts: [],
        floor: roster.map(() => []),
    };
    const rows: UsedRow[] = [];
    const stints: StintRow[] = [];
    const scores: [number, number, 0 | 1, number][] = [];
    const cells = Array<number>(48).fill(0);
    function basket(player: number, second: number, side: 0 | 1, points: 1 | 2) {
        const minute = Math.ceil(second / 60) - 1;
        scores.push([minute, second, side, points]);
        cells[minute] += side === 1 ? points : -points;
        pack.counts.push([minute, player, MINUTES_STATS.indexOf('pts'), points],
            [minute, player, MINUTES_STATS.indexOf(points === 2 ? 'fgm' : 'ftm'), 1],
            [minute, player, MINUTES_STATS.indexOf(points === 2 ? 'fga' : 'fta'), 1]);
    }
    for (let turn = 0; turn < 32; turn++) {
        const from = turn * 90, to = from + 90;
        const five = picks.map((id, i) => turn & (16 >> i) ? id : roster[i + 5]);
        for (const id of [...five, ...roster.slice(10)]) pack.floor[Number(id) - 1]!.push([from, to]);
        for (const id of five) stints.push({
            game_id: '42', player_id: id, period: Math.floor(from / 720) + 1,
            clock_in: 720 - from % 720, clock_out: 630 - from % 720,
        });
        rows.push({
            game_id: '42', opp_team_id: 71, lineup_id: five.join('-'),
            player_1: five[0], player_2: five[1], player_3: five[2], player_4: five[3], player_5: five[4],
            seconds: 90, poss: 1, opp_poss: 1, pts: 2, opp_pts: 1,
        });
        basket(10, from + 12, 0, 1);
        basket(Number(five[0]) - 1, to, 1, 2);
    }
    for (let i = 1; i < cells.length; i++) cells[i] += cells[i - 1];
    return { picks, roster, pack, rows, cells, scores, stints };
}
