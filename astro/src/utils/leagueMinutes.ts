/**
 * The league minutes table ('bball-league-minutes'), /nba/players/minutes: every NBA player's projected minutes in the next game, from the same rows as
 * the projected box scores (utils/projectedBox.ts). Every number is the producer's but two: the expected minutes, its chance of playing times
 * its minutes, and the change from the season average.
 */
import type { BoxRow } from './projectedBox';

export const MINUTES_SORTS = ['minutes', 'chance', 'expected', 'average', 'change'] as const;
export type MinutesSort = (typeof MINUTES_SORTS)[number];
export interface MinutesRow extends Record<MinutesSort, number | null> {
    id: number; name: string; team: number; opponent: number; home: boolean; date: string; status: string | null;
}

/** Each player's first game from `today` on: a player whose team changed keeps the row of the next one. */
export function nextGames(rows: readonly BoxRow[], today: string): MinutesRow[] {
    const next = new Map<number, BoxRow>();
    for (const r of rows) {
        const id = Number(r.player_id), had = next.get(id);
        if (r.game_date >= today && (!had || r.game_date < had.game_date)) next.set(id, r);
    }
    return [...next.values()].map((r) => ({
        id: Number(r.player_id), name: r.player_name, team: Number(r.team_id), opponent: Number(r.opponent_team_id), home: r.is_home, date: r.game_date, status: r.injury_status,
        minutes: r.proj_min, chance: r.play_prob, average: r.avg_min,
        expected: r.proj_min === null ? 0 : r.proj_min * (r.play_prob ?? 0),
        change: r.proj_min === null || r.avg_min === null ? null : r.proj_min - r.avg_min,
    }));
}

/** Most first; a player listed Out, who has no minutes, comes after everyone whatever the column. */
export const sortMinutes = (rows: readonly MinutesRow[], sort: MinutesSort): MinutesRow[] => [...rows].sort((a, b) =>
    Number(a.minutes === null) - Number(b.minutes === null) || (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity) || b.expected! - a.expected! || a.name.localeCompare(b.name));
