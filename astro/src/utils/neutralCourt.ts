/**
 * A men's college team's results as if every game were on a neutral court ('bball-neutral-results', ACC-2026-0724): each home
 * or away margin less what the home court is worth.
 *
 * The numbers are sportsdataverse-py's tools/models/mbb_team_insights (RESULT.md, part 3): points per 100 possessions, fitted
 * on 41,516 games between Division I teams, 2015 to 2022, teams and home edge solved together. Scored once on 2023 to 2026:
 * taking the edge out brought the margins of 5,162 rematches closer together, and counting the crowd beat one edge for all.
 */
import type { ScheduleRow } from './teamSeason';

/** the edge before an average crowd, what each unit of ln(attendance in thousands) adds, and the average of that log */
const EDGE = 4.534077, CROWD = 0.867193, CENTER = 1.03347;
/** 2020-21, played almost without crowds: that season's own edge */
const NO_CROWDS = { season: 2021, edge: 3.153971 };

/** What the home court is worth in points per 100 possessions. Attendance missing or 0 is "not counted", so an average crowd. */
export function homeEdge(season: number, attendance: number | null | undefined): number {
    if (season === NO_CROWDS.season) return NO_CROWDS.edge;
    return EDGE + (attendance && attendance > 0 ? CROWD * (Math.log(attendance / 1000) - CENTER) : 0);
}

export interface NeutralGame {
    game: ScheduleRow;
    attendance: number | null;
    margin: number;
    /** the margin as if on a neutral court */
    neutral: number;
}
export interface NeutralLine {
    key: 'home' | 'away' | 'neutral' | 'all';
    label: string;
    wins: number;
    losses: number;
    margin: number;
    neutralWins: number;
    neutralLosses: number;
    neutralMargin: number;
}
export interface NeutralResults {
    lines: NeutralLine[];
    /** the games with another winner on a neutral court, by date */
    decided: NeutralGame[];
    /** home and away games left out: no possessions counted */
    left: number;
}

const LABELS = { home: 'Home', away: 'Away', neutral: 'Neutral court', all: 'All games' } as const;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Null before the first finished game; no lines, only `left`, when none of the finished games can be counted. `attendance`: by ESPN game id. */
export function neutralResults(schedule: readonly ScheduleRow[], attendance: ReadonlyMap<string, number | null>, season: number): NeutralResults | null {
    let left = 0;
    const games = schedule.flatMap((game): NeutralGame[] => {
        if (game.teamScore === null || game.oppScore === null || game.teamScore === game.oppScore) return [];
        const margin = game.teamScore - game.oppScore, crowd = attendance.get(game.gameId) ?? null;
        if (game.venue === 'neutral') return [{ game, attendance: crowd, margin, neutral: margin }];
        const possessions = Number(game.rates?.possessions ?? 0);
        if (!(possessions > 0)) {
            left++;
            return [];
        }
        const edge = (homeEdge(season, crowd) * possessions) / 100;
        return [{ game, attendance: crowd, margin, neutral: margin + (game.venue === 'home' ? -edge : edge) }];
    });
    if (!games.length && !left) return null;
    const line = (key: NeutralLine['key']): NeutralLine[] => {
        const of = key === 'all' ? games : games.filter((g) => g.game.venue === key);
        if (!of.length) return [];
        const won = (k: 'margin' | 'neutral') => of.filter((g) => g[k] > 0).length;
        return [{
            key, label: LABELS[key], wins: won('margin'), losses: of.length - won('margin'), margin: mean(of.map((g) => g.margin)),
            neutralWins: won('neutral'), neutralLosses: of.length - won('neutral'), neutralMargin: mean(of.map((g) => g.neutral)),
        }];
    };
    return { lines: (['home', 'away', 'neutral', 'all'] as const).flatMap(line), decided: games.filter((g) => g.margin > 0 !== g.neutral > 0), left };
}
