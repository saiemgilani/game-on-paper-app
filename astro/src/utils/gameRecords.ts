/**
 * College game records (/records, 'cfb-game-records'): the most points, biggest margins, highest totals and biggest crowds in games between
 * two FBS teams since 2001. The regular season is read through floors no top ten falls under (`POINTS_FLOOR`, `CROWD_FLOOR`): a margin is
 * never more than the winner's points, and one side of a total holds at least half of it. The bowls are few enough to read whole.
 */
export const RECORDS_FIRST_SEASON = 2001;
export const POINTS_FLOOR = 60;
export const CROWD_FLOOR = 108_000;
export const RECORDS_SHOWN = 10;

export interface RecordRow {
    game_id: number | string; season: number; start_date: string; completed: boolean | null; neutral_site: boolean | null;
    home_id: number | string; home_team: string; home_points: number | null;
    away_id: number | string; away_team: string; away_points: number | null;
    attendance: number | null; venue: string | null;
}
export interface RecordSide { id: string; name: string; points: number }
export interface RecordGame { id: string; season: number; date: string; winner: RecordSide; loser: RecordSide; crowd: number | null; venue: string; value: number }
export interface RecordList { key: 'points' | 'margin' | 'total' | 'crowd'; games: RecordGame[] }

const DAY = 86_400_000;
export function gameRecords(rows: readonly RecordRow[]): RecordList[] {
    const seen = new Map<string, number[]>(), ids = new Set<string>(), games: Omit<RecordGame, 'value'>[] = [];
    for (const r of rows) {
        if (!r.completed || r.home_points === null || r.away_points === null || r.home_points + r.away_points === 0 || ids.has(String(r.game_id))) continue;
        ids.add(String(r.game_id));
        // a few games are in the table under two ids, a day apart at most
        const pair = [String(r.home_id), String(r.away_id)].sort().join('-'), at = Date.parse(r.start_date);
        const before = seen.get(pair) ?? [];
        if (before.some((t) => Math.abs(t - at) <= DAY)) continue;
        seen.set(pair, [...before, at]);
        const home = { id: String(r.home_id), name: r.home_team, points: r.home_points }, away = { id: String(r.away_id), name: r.away_team, points: r.away_points };
        const [winner, loser] = home.points >= away.points ? [home, away] : [away, home];
        games.push({ id: String(r.game_id), season: r.season, date: r.start_date, winner, loser, crowd: r.attendance || null, venue: (r.venue ?? '').replace(/ \([^)]*\)$/, '') });
    }
    const of: Record<RecordList['key'], (g: Omit<RecordGame, 'value'>) => number | null> = {
        points: (g) => g.winner.points, margin: (g) => g.winner.points - g.loser.points, total: (g) => g.winner.points + g.loser.points, crowd: (g) => g.crowd,
    };
    return (Object.keys(of) as RecordList['key'][]).map((key) => ({
        key,
        games: games.flatMap((g) => { const value = of[key](g); return value === null ? [] : [{ ...g, value }]; })
            // the newer game first on a tie
            .sort((a, b) => b.value - a.value || b.date.localeCompare(a.date)).slice(0, RECORDS_SHOWN),
    }));
}
/** Each game's place, a tie sharing it: 1, 2, 2, 4. */
export const places = (games: readonly RecordGame[]) => games.map((g) => games.findIndex((x) => x.value === g.value) + 1);
