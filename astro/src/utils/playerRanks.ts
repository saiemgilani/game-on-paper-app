/** The three views of /<league>/players/ranks ('bball-player-rank-table'): which columns of `{lg}.player_season_ranks` each shows, and the list's order. */
import type { PlayerRankRow } from '../resources/playerSeasonRanks';

export interface RankStat { key: string; label: string; /** as a sentence names it */ name: string; /** what the header's title adds */ note?: string; kind: 'dec' | 'pct'; /** false: the table gives the rate but never ranks it */ ranked?: false }
export type RankView = 'game' | 'per36' | 'shooting';

const COUNTS: [key: string, label: string, noun: string][] = [
    ['pts', 'PTS', 'points'], ['reb', 'REB', 'rebounds'], ['ast', 'AST', 'assists'], ['stl', 'STL', 'steals'], ['blk', 'BLK', 'blocks'], ['fg3m', '3PM', 'threes made'], ['tov', 'TOV', 'turnovers'],
];
const counts = (suffix: string, per: string): RankStat[] => COUNTS.map(([key, label, noun]) => ({ key: `${key}_${suffix}`, label, name: `${noun} ${per}`, kind: 'dec', ...(key === 'tov' ? { note: 'fewest first' } : {}) }));

export const RANK_VIEWS: Record<RankView, { label: string; noun: string; stats: RankStat[]; first: string }> = {
    game: { label: 'Per game', noun: 'per game', first: 'pts_pg', stats: [...counts('pg', 'a game'), { key: 'min_pg', label: 'MIN', name: 'minutes a game', kind: 'dec' }] },
    per36: { label: 'Per 36 minutes', noun: 'per 36 minutes', first: 'pts_per36', stats: counts('per36', 'per 36 minutes') },
    shooting: {
        label: 'Shooting', noun: 'shooting', first: 'ts_pct', stats: [
            { key: 'ts_pct', label: 'TS%', name: 'true shooting', note: 'points over twice the shot attempts, free throws included', kind: 'pct' },
            { key: 'efg_pct', label: 'eFG%', name: 'effective field goal percentage', note: 'a three counts one and a half times', kind: 'pct' },
            { key: 'fg_pct', label: 'FG%', name: 'field goal percentage', kind: 'pct' },
            { key: 'fg3_pct', label: '3P%', name: 'three-point percentage', note: 'not ranked, because one season has too few attempts for it to settle', kind: 'pct', ranked: false },
            { key: 'ft_pct', label: 'FT%', name: 'free throw percentage', kind: 'pct' },
            { key: 'usg_pct', label: 'USG%', name: 'usage', note: "the share of the team's possessions the player finished while on the floor", kind: 'dec' },
        ],
    },
};

/** Best rank first; a player the table does not rank in that stat (too few attempts) is not in its list. */
export const byRank = (rows: readonly PlayerRankRow[], stat: string): PlayerRankRow[] =>
    rows.filter((r) => r[`${stat}_rank`] !== null).sort((a, b) => a[`${stat}_rank`]! - b[`${stat}_rank`]! || b.minutes - a.minutes || a.athlete_id - b.athlete_id);

/**
 * A stat's ranked players. The table gives players level on a value the mean of their ranks: `place` is the first of those (two level at the top
 * are both 1st, not 1.5th), and `percentile` is the table's own `_pct`, 100 (n + 1 - rank) / (n + 1), which is not read.
 */
export interface RankScale { n: number; place: (rank: number) => number; percentile: (rank: number) => number }
export const rankScales = (rows: readonly PlayerRankRow[], stats: readonly RankStat[]): Map<string, RankScale> => new Map(stats.filter((s) => s.ranked !== false).map((s) => {
    const level = new Map<number, number>();
    let n = 0;
    for (const r of rows) { const rank = r[`${s.key}_rank`]; if (rank !== null) { n++; level.set(rank, (level.get(rank) ?? 0) + 1); } }
    return [s.key, { n, place: (rank) => rank - (level.get(rank)! - 1) / 2, percentile: (rank) => (100 * (n + 1 - rank)) / (n + 1) }];
}));
/** A header's title: the stat's name, then its note. */
export const statTitle = (s: RankStat): string => `${s.name[0].toUpperCase()}${s.name.slice(1)}${s.note ? `: ${s.note}` : ''}`;
