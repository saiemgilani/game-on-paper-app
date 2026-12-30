import { regulationFor } from '../../src/basketball/config';
import { clockSeconds, gameSeconds, periodStart } from '../../src/utils/gameFlow';
import type { BasketballLeague } from '../../src/utils/league';

interface Play {
    period_number: number;
    clock_display_value: string;
    start_game_seconds_remaining: number;
    team_id: number | null;
    home_score: number;
    away_score: number;
}
interface Flow {
    game_seconds: number;
    is_home: boolean;
    lead_sec: number;
    trail_sec: number;
    tied_sec: number;
    avg_margin: number;
}
interface Capture {
    league: BasketballLeague;
    season: number;
    schedule: { home_id: number; away_id: number; format_regulation_periods: number }[];
    pbp: Play[];
    flow: Flow[];
}

// These four named finals retain the closing non-scoring plays. Each
// interval belongs to the margin before the next play changes the score.
export function checkGuestFlow(game: Capture, check: (ok: boolean, label: string) => void) {
    const [schedule] = game.schedule;
    const { periods, periodMinutes } = regulationFor(game.league, game.season);
    const length = periodMinutes * 60;
    check(schedule.format_regulation_periods === periods, 'regulation');
    const regulation = periods * length;
    let elapsed = 0, margin = 0, weighted = 0;
    let home = 0, away = 0, tied = 0;
    for (const play of game.pbp) {
        check(play.team_id === null || play.team_id === schedule.home_id || play.team_id === schedule.away_id, 'play team');
        const period = play.period_number;
        const left = typeof play.clock_display_value === 'string' ? clockSeconds(play.clock_display_value) : null;
        const end = periodStart(period + 1, periods, length);
        const now = end - (left ?? NaN);
        // ESPN's remaining time resets to five minutes for each overtime.
        check(now >= elapsed && now >= periodStart(period, periods, length) && now <= end
            && play.start_game_seconds_remaining === (period > periods ? left : regulation - end + Number(left)), 'clock');
        const delta = now - elapsed;
        if (margin > 0) home += delta;
        else if (margin < 0) away += delta;
        else tied += delta;
        weighted += margin * delta;
        elapsed = now;
        margin = play.home_score - play.away_score;
    }
    const duration = gameSeconds(game.pbp.at(-1)?.period_number ?? 0, periods, length);
    check(elapsed === duration, 'final buzzer');
    // Fractional clocks introduce floating point noise when summed.
    const matches = (value: number, expected: number) => Number.isFinite(value) && Math.abs(value - expected) < 1e-8;
    for (const row of game.flow) {
        check(row.game_seconds === duration, 'duration');
        check(matches(row.lead_sec, row.is_home ? home : away) && matches(row.trail_sec, row.is_home ? away : home)
            && matches(row.tied_sec, tied), 'lead time');
        check(matches(row.avg_margin, (row.is_home ? weighted : -weighted) / duration), 'average margin');
    }
}
