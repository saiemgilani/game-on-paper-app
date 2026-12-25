/**
 * Projected box scores ('bball-projected-box', ACC-2026-0426), /nba/projections: sportsdataverse-py's nba_projected_box as sdv-db stores it
 * (nba_stats.projected_box and projected_box_grades). Every number is the producer's; this groups the rows into games and adds up the grades.
 * Times are US Eastern without a zone.
 */
export const STATS = ['pts', 'reb', 'ast', 'fg3m', 'stl', 'tov'] as const;
export type Stat = (typeof STATS)[number];

export type BoxRow = {
    game_id: string; game_date: string; team_id: number | string; opponent_team_id: number | string; is_home: boolean; tip_off: string | null;
    player_id: number | string; player_name: string; report_datetime: string | null; report_submitted: boolean | null; injury_status: string | null;
    /** 0 when listed Out; the minutes and stats are null then */
    play_prob: number | null; proj_min: number | null; proj_team_pts: number | null; games: number; avg_min: number | null;
    /** the rows were made before the game started, and are kept as they were then */
    before_tip: boolean; built_at: string;
} & Record<`proj_${Stat}`, number | null>;
export interface GradeRow { game_date: string; stat: string; n: number; error: number | null; avg_error: number | null; before_tip: boolean }

export interface ProjectedPlayer { id: number; name: string; status: string | null; chance: number | null; minutes: number | null; stats: (number | null)[] }
export interface ProjectedTeam { id: number; points: number | null; players: ProjectedPlayer[] }
export interface ProjectedGame { id: string; tip: string | null; away: ProjectedTeam; home: ProjectedTeam; report: string | null; /** both teams had filed their part of the report */ filed: boolean; ahead: boolean; built: string }

const expected = (p: ProjectedPlayer) => (p.chance ?? 0) * (p.minutes ?? -1);

function teamOf(rows: readonly BoxRow[]): ProjectedTeam {
    const players = rows.map((r): ProjectedPlayer => ({ id: Number(r.player_id), name: r.player_name, status: r.injury_status, chance: r.play_prob, minutes: r.proj_min, stats: STATS.map((s) => r[`proj_${s}`]) }));
    // the players expected to play the most first, the ones listed Out last
    players.sort((a, b) => Number(a.minutes === null) - Number(b.minutes === null) || expected(b) - expected(a) || a.name.localeCompare(b.name));
    return { id: Number(rows[0].team_id), points: rows.find((r) => r.proj_team_pts !== null)?.proj_team_pts ?? null, players };
}

/** A day's games in order of tip-off. A game with one team's rows only (its first three games of the season) is left out. */
export function gamesOf(rows: readonly BoxRow[]): ProjectedGame[] {
    return [...Map.groupBy(rows, (r) => r.game_id)].flatMap(([id, g]) => {
        const home = g.filter((r) => r.is_home), away = g.filter((r) => !r.is_home);
        if (!home.length || !away.length) return [];
        return [{ id, tip: g[0].tip_off, home: teamOf(home), away: teamOf(away), report: g[0].report_datetime, filed: g.every((r) => r.report_submitted === true), ahead: g.every((r) => r.before_tip), built: g[0].built_at }];
    }).sort((a, b) => (a.tip ?? '~').localeCompare(b.tip ?? '~') || a.id.localeCompare(b.id));
}

export interface Grade { stat: string; n: number; error: number; /** the player's season average's; null for the chance of playing */ average: number | null }
export interface Grades { /** counted from projections made before tip-off, else from ones made afterwards */ ahead: boolean; days: number; lines: Grade[] }

/** The season's errors by stat, over players. Once any game was projected ahead of its tip-off, only those count. */
export function gradesOf(rows: readonly GradeRow[]): Grades | null {
    const ahead = rows.some((r) => r.before_tip), counted = rows.filter((r) => r.before_tip === ahead && r.error !== null && r.n > 0);
    if (!counted.length) return null;
    const mean = (some: readonly GradeRow[], key: 'error' | 'avg_error') => some.reduce((t, r) => t + r[key]! * r.n, 0) / some.reduce((t, r) => t + r.n, 0);
    const lines = ['min', ...STATS, 'play'].flatMap((stat): Grade[] => {
        const own = counted.filter((r) => r.stat === stat);
        if (!own.length) return [];
        return [{ stat, n: own.reduce((t, r) => t + r.n, 0), error: mean(own, 'error'), average: own.every((r) => r.avg_error !== null) ? mean(own, 'avg_error') : null }];
    });
    return { ahead, days: new Set(counted.map((r) => r.game_date)).size, lines };
}

/** "7:30 PM ET" from the producer's Eastern clock time; midnight's report is "12:00 AM ET". */
export function easternClock(at: string | null): string | null {
    const m = at?.match(/[T ](\d{2}):(\d{2})/);
    if (!m) return null;
    const hour = Number(m[1]);
    return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? 'AM' : 'PM'} ET`;
}
