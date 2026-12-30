import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { checkGuestFlow } from './guest-flow';

/** Offline evidence for the six named finals. Corrections in other feeds can require a separate replay. */
export function guestScoring(scope: string, id: string) {
    const football = scope === 'cfb' || scope === 'nfl';
    const name = football ? 'game-' + id + (scope === 'nfl' ? '-nfl' : '') : 'game-flow-' + scope + '-' + id;
    const raw = gunzipSync(readFileSync(new URL('../../test/fixtures/' + name + '.json.gz', import.meta.url)));
    return replayGuestScoring(scope, id, raw.toString());
}

// Both named football finals use a countdown in seconds with a display
// clock. The clock can reset only at a new period. A conversion can tie it.
function orderedClocks(plays: { period: { number: number }; clock: { value: number; displayValue: string } }[]) {
    let period = 0, previous = 0;
    for (const play of plays) {
        const seconds = play.clock?.value;
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > 900
            || (play.period.number === period && seconds > previous)) return false;
        const display = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        if (play.clock.displayValue !== display) return false;
        period = play.period.number;
        previous = seconds;
    }
    return true;
}

export function replayGuestScoring(scope: string, id: string, raw: string) {
    const football = scope === 'cfb' || scope === 'nfl';
    const capture = JSON.parse(raw);
    const check = (ok: boolean, label: string) => {
        if (!ok) throw new Error(scope + ' game ' + id + ' scoring mismatch at ' + label);
    };
    check(String(football ? capture.gameId : capture.espnGameId) === id, 'game ID');
    // These play feeds use ESPN team IDs, even where the flow summary uses league IDs.
    const sideId = (side: 'home' | 'away') => football
        ? capture.header.competitions[0].competitors.find((team: { homeAway: string }) => team.homeAway === side)?.id
        : capture.schedule[0][side + '_id'];
    const homeId = sideId('home'), awayId = sideId('away');
    check(homeId != null && awayId != null && String(homeId) !== String(awayId), 'scoring sides');
    let home = 0, away = 0, leader = 0, changes = 0, scores = 0;
    let homeLead = 0, awayLead = 0, ties = 0, period = 0, sequence = 0;
    const periods: { home: number; away: number }[] = [];
    const college = scope === 'mbb' || scope === 'wbb';
    const playIds = new Set<string>();
    for (const play of football ? capture.scoringPlays : capture.pbp) {
        // ESPN prefixes the play ID with the game. College basketball
        // repeats IDs, so its own play order remains authoritative there.
        const playId = String(play.id);
        check(playId.startsWith(id) && /^[0-9]+$/.test(playId.slice(id.length)), 'play identity');
        if (!college) {
            check(!playIds.has(playId), 'duplicate play');
            playIds.add(playId);
        }
        const current = football ? play.period.number : play.period_number;
        check(Number.isInteger(current) && current > 0 && current >= period, 'period order');
        period = current;
        if (!football) {
            // A missing rebound or timeout can leave every scoring total unchanged.
            sequence++;
            check(play.game_play_number === sequence, 'play order');
        }
        const h = football ? play.homeScore : play.home_score;
        const a = football ? play.awayScore : play.away_score;
        if (!football) {
            const delta = h - home + a - away;
            check(play.scoring_play === (delta > 0), 'scoring marker at play ' + sequence);
            // College misses also carry the attempted shot value.
            if (h === home && a === away) continue;
            check(play.score_value === delta, 'scoring value at play ' + sequence);
        }
        check(Number.isInteger(h) && Number.isInteger(a) && ((h > home && a === away) || (a > away && h === home)), 'score ' + (scores + 1));
        check((football ? play.team?.id : play.team_id) === (h > home ? homeId : awayId), 'scoring team at score ' + (scores + 1));
        const next = Math.sign(h - a);
        if (!next) ties++;
        if (next && leader && next !== leader) changes++;
        leader = next || leader;
        home = h;
        away = a;
        homeLead = Math.max(homeLead, home - away);
        awayLead = Math.max(awayLead, away - home);
        scores++;
        if (football) periods[period - 1] = { home, away };
    }
    if (football) {
        check(capture.header.id === id && capture.header.competitions.length === 1, 'competition');
        const game = capture.header.competitions[0];
        check(game.id === id && game.status.type.completed === true, 'completed game');
        const sides = game.competitors;
        check(sides.length === 2 && game.home.id === homeId && game.away.id === awayId, 'competitors');
        check(orderedClocks(capture.scoringPlays), 'scoring clock');
        // Scoring plays are a separate feed. Verify the non-scoring rows too.
        // CFB's long numeric IDs lose precision in JSON. Play numbers
        // distinguish repeated IDs and can skip filtered rows.
        for (const play of capture.plays) {
            const key = String(play.id);
            check(String(play.game_id) === id && key.startsWith(id) && /^[0-9]+$/.test(key.slice(id.length)), 'play identity');
            check(Number.isSafeInteger(play.game_play_number) && play.game_play_number > sequence, 'play order');
            sequence = play.game_play_number;
        }
        const lastPeriod = capture.plays.at(-1)?.period;
        for (const side of ['home', 'away'] as const) {
            const team = sides.find((t: { homeAway: string }) => t.homeAway === side);
            check(team.winner === (side === 'home' ? home > away : away > home), side + ' winner');
            check(team.linescores.length === lastPeriod && period <= lastPeriod, side + ' period count');
            let total = 0;
            for (const [i, line] of team.linescores.entries()) {
                const before = total;
                check(typeof line.displayValue === 'string' && /^\d+$/.test(line.displayValue), side + ' period score');
                total += Number(line.displayValue);
                check((periods[i]?.[side] ?? before) === total, side + ' period ' + (i + 1));
            }
            check(total === Number(team.score) && total === (side === 'home' ? home : away), side + ' final');
        }
    } else {
        const final = capture.schedule[0];
        check(capture.schedule.length === 1 && capture.league === scope && String(final.id) === id && final.status_type_completed === true, 'completed schedule');
        // Pro game and team IDs use a different namespace from ESPN.
        // Resolve from the captured mapping, preserving leading zeroes.
        const [mapping] = capture.resolve;
        const gameId = college ? mapping.contest_id : mapping[scope + '_game_id'];
        check(capture.resolve.length === 1 && mapping.espn_game_id === id && gameId &&
            capture.season === final.season && capture.flow.length === 2, 'game mapping');
        const team = (side: string) => college ? final[side + '_id'] : mapping[scope + '_' + side + '_team_id'];
        const mapped = [team('home'), team('away')];
        check(mapped.every(t => (typeof t === 'string' || typeof t === 'number') && /^[1-9]\d*$/.test(String(t))
            && Number.isSafeInteger(Number(t))) && String(mapped[0]) !== String(mapped[1]), 'mapped teams');
        check(home === final.home_score && away === final.away_score, 'schedule');
        for (const isHome of [true, false]) {
            const row = capture.flow.find((r: { is_home: boolean }) => r.is_home === isHome);
            check(row?.game_id === gameId && row.season === final.season, 'flow game');
            check(String(row.team_id) === String(team(isHome ? 'home' : 'away')) &&
                String(row.opp_team_id) === String(team(isHome ? 'away' : 'home')), 'opponents');
            check(row.times_tied === ties && row.won === (isHome ? home > away : away > home), 'ties and winner');
            check(row?.largest_lead === (isHome ? homeLead : awayLead) &&
                row.largest_deficit === (isHome ? awayLead : homeLead), 'lead margins');
            check(row?.pts === (isHome ? home : away) && row.opp_pts === (isHome ? away : home) && row.lead_changes === changes, 'game flow');
        }
        checkGuestFlow(capture, check);
    }
    return { home, away, scores, changes, ties, homeLead, awayLead };
}
