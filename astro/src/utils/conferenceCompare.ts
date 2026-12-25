/**
 * Two conferences beside each other on the conference hub's Compare section ('cfb-conference-compare'): how good the middle team is, how
 * many teams are near the top, how each did against the rest of the FBS, and every game between them by season. Members are each season's own.
 */
import { conferenceLine, type LadderTeamRow } from './conferenceLadder';

export interface CompareGameRow {
    game_id: number | string; season: number; start_date: string | null; completed: boolean | null;
    home_id: number | string | null; home_conference: string | null; home_points: number | null;
    away_id: number | string | null; away_conference: string | null; away_points: number | null;
}
export interface CompareRecord { wins: number; losses: number }
/** What the schedule calls each line: the Pac-10 became the Pac-12 in 2011. */
export const scheduleNames = (conference: string): string[] => (conference === 'Pac-12' ? ['Pac-12', 'Pac-10'] : [conference]);

/** Finished games, once each: the table holds a few twice, under two ids a day apart at most. */
function finished(rows: readonly CompareGameRow[]): CompareGameRow[] {
    const seen = new Set<string>();
    return [...rows].sort((a, b) => Number(a.game_id) - Number(b.game_id)).filter((r) => {
        if (!r.completed || !r.start_date || r.home_points === null || r.away_points === null || Number(r.home_points) === Number(r.away_points)) return false;
        const key = `${[String(r.home_id), String(r.away_id)].sort().join(':')}:${Number(r.home_points) + Number(r.away_points)}:${r.start_date.slice(0, 7)}`;
        return seen.has(key) ? false : Boolean(seen.add(key));
    });
}
/** `conference`'s record over `rows` in the games against `against` (any other FBS conference or independent when left out). */
export function recordAgainst(rows: readonly CompareGameRow[], conference: string, against?: string): CompareRecord {
    const out = { wins: 0, losses: 0 };
    for (const g of finished(rows)) {
        const [home, away] = [conferenceLine(g.home_conference ?? ''), conferenceLine(g.away_conference ?? '')];
        if (home === away || (home !== conference && away !== conference)) continue;
        if (against && home !== against && away !== against) continue;
        out[(Number(g.home_points) > Number(g.away_points)) === (home === conference) ? 'wins' : 'losses']++;
    }
    return out;
}

export interface CompareSide { median: number | null; top12: number; top25: number; others: CompareRecord }
export interface ConferenceCompare {
    sides: [CompareSide, CompareSide];
    /** the first conference's record against the second, all time and by season, newest first */
    meetings: CompareRecord; seasons: (CompareRecord & { season: number })[];
}
/** `season` is every FBS game of the season, `between` every game between the two conferences. */
export function conferenceCompare(a: { conference: string; teams: readonly LadderTeamRow[] }, b: { conference: string; teams: readonly LadderTeamRow[] }, season: readonly CompareGameRow[], between: readonly CompareGameRow[]): ConferenceCompare {
    const side = ({ conference, teams }: typeof a): CompareSide => {
        const nets = teams.map((t) => t.net_adj_epa).filter((v): v is number => typeof v === 'number').sort((x, y) => x - y), mid = nets.length >> 1;
        const within = (n: number) => teams.filter((t) => typeof t.net_adj_epa_rank === 'number' && t.net_adj_epa_rank <= n).length;
        return { median: !nets.length ? null : nets.length % 2 ? nets[mid] : (nets[mid - 1] + nets[mid]) / 2, top12: within(12), top25: within(25), others: recordAgainst(season, conference) };
    };
    const seasons = [...new Set(between.map((g) => Number(g.season)))].sort((x, y) => y - x)
        .map((y) => ({ season: y, ...recordAgainst(between.filter((g) => Number(g.season) === y), a.conference, b.conference) })).filter((s) => s.wins + s.losses > 0);
    return { sides: [side(a), side(b)], meetings: { wins: seasons.reduce((n, s) => n + s.wins, 0), losses: seasons.reduce((n, s) => n + s.losses, 0) }, seasons };
}
