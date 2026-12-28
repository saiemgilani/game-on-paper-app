import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/** Offline evidence for the six named finals. Corrections in other feeds can require a separate replay. */
export function guestScoring(scope: string, id: string) {
    const football = scope === 'cfb' || scope === 'nfl';
    const name = football ? 'game-' + id + (scope === 'nfl' ? '-nfl' : '') : 'game-flow-' + scope + '-' + id;
    const capture = JSON.parse(gunzipSync(readFileSync(new URL('../../test/fixtures/' + name + '.json.gz', import.meta.url))).toString());
    const check = (ok: boolean, label: string) => {
        if (!ok) throw new Error(name + ' scoring mismatch at ' + label);
    };
    check(String(football ? capture.gameId : capture.espnGameId) === id, 'game ID');
    let home = 0, away = 0, leader = 0, changes = 0, scores = 0;
    const periods: { home: number; away: number }[] = [];
    for (const play of football ? capture.scoringPlays : capture.pbp) {
        const h = football ? play.homeScore : play.home_score;
        const a = football ? play.awayScore : play.away_score;
        if (!football && h === home && a === away) continue;
        check(Number.isInteger(h) && Number.isInteger(a) && ((h > home && a === away) || (a > away && h === home)), 'score ' + (scores + 1));
        const next = Math.sign(h - a);
        if (next && leader && next !== leader) changes++;
        leader = next || leader;
        home = h;
        away = a;
        scores++;
        if (football) periods[play.period.number - 1] = { home, away };
    }
    if (football) {
        const sides = capture.header.competitions[0].competitors;
        for (const side of ['home', 'away'] as const) {
            const team = sides.find((t: { homeAway: string }) => t.homeAway === side);
            let total = 0;
            for (const [i, line] of team.linescores.entries()) {
                const before = total;
                total += Number(line.displayValue);
                check((periods[i]?.[side] ?? before) === total, side + ' period ' + (i + 1));
            }
            check(total === Number(team.score) && total === (side === 'home' ? home : away), side + ' final');
        }
    } else {
        const final = capture.schedule[0];
        check(home === final.home_score && away === final.away_score, 'schedule');
        for (const isHome of [true, false]) {
            const row = capture.flow.find((r: { is_home: boolean }) => r.is_home === isHome);
            check(row?.pts === (isHome ? home : away) && row.opp_pts === (isHome ? away : home) && row.lead_changes === changes, 'game flow');
        }
    }
    return { home, away, scores, changes };
}
