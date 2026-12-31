/**
 * Team compare (/teams/compare and the /nfl twin, 'team-compare'): up to four team-seasons in columns. The picks are the URL,
 * `team` and `season` repeated in step (`?team=61&season=2026&team=194&season=2025`), so a comparison is a link.
 */
import { leaguePath } from './league';
import { retrieveAllTeams } from './teams';
import type { FootballLeague } from './teamGames';

/** The teams a reader without Plus compares, once Plus launched. */
export const FREE_TEAMS = 2;
export const MAX_TEAMS = 4;

export interface TeamPick { id: string; season: number }

/** The picks the site has a season for, in order, each once, MAX_TEAMS at most. `dropped` counts the others. */
export function parsePicks(params: URLSearchParams, league: FootballLeague): { picks: TeamPick[]; dropped: number } {
    const teams = params.getAll('team'), seasons = params.getAll('season');
    const index = new Map(retrieveAllTeams(league).map((t) => [String(t.team_id), t]));
    const picks: TeamPick[] = [];
    let dropped = 0;
    teams.forEach((id, i) => {
        if (!id) return; // a row of the form left blank
        const season = Number(seasons[i]);
        if (picks.length === MAX_TEAMS || !index.get(id)?.seasons.includes(season)) { dropped++; return; }
        if (!picks.some((p) => p.id === id && p.season === season)) picks.push({ id, season });
    });
    return { picks, dropped };
}

export function comparePath(league: FootballLeague, picks: readonly TeamPick[]): string {
    const q = picks.map((p) => `team=${p.id}&season=${p.season}`).join('&');
    return leaguePath(league, `/teams/compare${q ? `?${q}` : ''}`);
}

/** team_summaries columns, each with its producer `_rank` (1 is best on both sides of the ball). */
export const COMPARE_SECTIONS: readonly { title: string; metrics: readonly string[] }[] = [
    { title: 'Overall', metrics: ['net_adj_epa', 'EPAplay_margin', 'success_margin', 'yardsplay_margin'] },
    { title: 'Offense', metrics: ['adj_off_epa', 'EPAplay_off', 'success_off', 'yardsplay_off', 'EPAplay_off_pass', 'EPAplay_off_rush', 'havoc_off'] },
    { title: 'Defense', metrics: ['adj_def_epa', 'EPAplay_def', 'success_def', 'yardsplay_def', 'EPAplay_def_pass', 'EPAplay_def_rush', 'havoc_def'] },
];
export const COMPARE_COLUMNS: string[] = COMPARE_SECTIONS.flatMap((s) => [...s.metrics]);

/** The lowest rank, when two or more have one and they differ; null otherwise. */
export function bestOf(ranks: readonly (number | null)[]): number | null {
    const known = ranks.filter((r): r is number => r !== null);
    return known.length >= 2 && new Set(known).size > 1 ? Math.min(...known) : null;
}
