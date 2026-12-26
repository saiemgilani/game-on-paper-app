/**
 * Every college team before its season ('bball-preseason', ACC-2026-0316): sdv-db's `preseason_outlook` (the rating last season's results point
 * to, its projected record and what the roster moves add up to), with where each team stands now by `team_strength`.
 *
 * The two ratings are on different scales (the box score's and the possessions'), so a team's places are compared, never its ratings.
 */

/** A player a team kept, brought in or lost, by last season's points, rebounds and assists. */
export interface MovedPlayer { name: string; pts: number; reb: number; ast: number; games: number; /** where he came from or went; null: on no college team now */ team: string | null; teamId: number | null }
type Top = 'back' | 'in' | 'lost';
type TopColumns = { [K in Top as `top_${K}_name`]: string | null } & { [K in Top as `top_${K}_${'gp' | 'pts' | 'reb' | 'ast'}`]: number | null };
/** A `preseason_outlook` row. */
export interface OutlookRow extends TopColumns {
    team_id: number; conference_id: string | null; conference: string | null;
    rating: number; rating_lo: number; rating_hi: number; rating_rank: number;
    games: number; proj_wins: number; proj_losses: number; wins_lo: number; wins_hi: number;
    back_min_pct: number | null; n_in: number | null; n_new: number | null;
    top_in_team_id: number | null; top_in_team_name: string | null; top_lost_team_id: number | null; top_lost_team_name: string | null;
}
export const OUTLOOK_COLUMNS = ['team_id', 'conference_id', 'conference', 'rating', 'rating_lo', 'rating_hi', 'rating_rank', 'games', 'proj_wins', 'proj_losses', 'wins_lo', 'wins_hi', 'back_min_pct', 'n_in', 'n_new',
    ...(['back', 'in', 'lost'] as const).flatMap((k) => ['name', 'gp', 'pts', 'reb', 'ast'].map((c) => `top_${k}_${c}`)), 'top_in_team_id', 'top_in_team_name', 'top_lost_team_id', 'top_lost_team_name'].join(',');
export interface NowRow { team_id: number | string; wins: number | null; losses: number | null; adj_net_rtg_rank: number | null }

export interface PreseasonLine {
    id: number; conferenceId: string | null; conference: string | null;
    rank: number; rating: number; lo: number; hi: number;
    wins: number; losses: number; winsLo: number; winsHi: number;
    /** 0 to 100, the share of last season's minutes played by returners */
    back: number | null;
    transfers: number | null; newcomers: number | null;
    top: Record<Top, MovedPlayer | null>;
    now: { wins: number | null; losses: number | null; rank: number } | null;
    /** places up (positive) or down since the preseason; null before a team has a rating of its own */
    moved: number | null;
}

/** Column key to the order it sorts in; every one but the preseason place reads best or most first. */
export const PRESEASON_SORTS = ['rank', 'wins', 'back', 'now', 'moved'] as const;
export type PreseasonSort = (typeof PRESEASON_SORTS)[number];

const player = (r: OutlookRow, k: Top): MovedPlayer | null => {
    const name = r[`top_${k}_name`];
    if (!name) return null;
    return { name, pts: r[`top_${k}_pts`] ?? 0, reb: r[`top_${k}_reb`] ?? 0, ast: r[`top_${k}_ast`] ?? 0, games: r[`top_${k}_gp`] ?? 0, team: k === 'in' ? r.top_in_team_name : k === 'lost' ? r.top_lost_team_name : null,
        teamId: k === 'in' ? r.top_in_team_id : k === 'lost' ? r.top_lost_team_id : null };
};

export function preseasonBoard(rows: readonly OutlookRow[], strength: readonly NowRow[]): PreseasonLine[] {
    const now = new Map(strength.map((s) => [String(s.team_id), s]));
    return rows.map((r) => {
        const s = now.get(String(r.team_id)), place = s?.adj_net_rtg_rank ?? null;
        return {
            id: Number(r.team_id), conferenceId: r.conference_id, conference: r.conference,
            rank: r.rating_rank, rating: r.rating, lo: r.rating_lo, hi: r.rating_hi,
            wins: r.proj_wins, losses: r.proj_losses, winsLo: r.wins_lo, winsHi: r.wins_hi,
            back: r.back_min_pct == null ? null : r.back_min_pct * 100, transfers: r.n_in, newcomers: r.n_new,
            top: { back: player(r, 'back'), in: player(r, 'in'), lost: player(r, 'lost') },
            now: s && place !== null ? { wins: s.wins, losses: s.losses, rank: place } : null,
            moved: place === null ? null : r.rating_rank - place,
        };
    });
}

/** The board in a column's order; a team without the number goes last, ties by preseason place. */
export function sortPreseason(lines: readonly PreseasonLine[], sort: PreseasonSort): PreseasonLine[] {
    const value = (l: PreseasonLine): number | null => ({ rank: -l.rank, wins: l.wins, back: l.back, now: l.now ? -l.now.rank : null, moved: l.moved })[sort];
    return [...lines].sort((a, b) => {
        const x = value(a), y = value(b);
        return (x === null ? 1 : 0) - (y === null ? 1 : 0) || (y ?? 0) - (x ?? 0) || a.rank - b.rank;
    });
}
