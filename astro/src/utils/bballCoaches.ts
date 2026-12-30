/**
 * Head-coach boards (BB-G9): the NBA and the WNBA behind 'bball-coaches', MBB and WBB behind 'bball-college-coaches'
 * (NM-0408). The football boards' layout (utils/coaches.ts) on sdv-db's `coach_seasons` / `coach_careers` (sdv-db #196,
 * sdv-py nba_coach_seasons #1109; college: mbb_coach_seasons / wbb_coach_seasons over the stats.ncaa.org coach cards).
 *
 * Every rate, rank and percentile is the producer's (rule B6): `<m>_rank` is 1 = best in the metric's own direction
 * (DRtg, TOV% and the defensive factors rank low-first), `<m>_pct` is 0-100 among the same cohort, and a row outside
 * the cohort (a coach-season under half the most games any team played; a career under one full season) has a null
 * rank. The page sorts and formats; it never ranks.
 */
import type { CoachBoard, CoachBoardColumn, CoachRow, CoachSortDir } from './coaches';
import { numericValue, sortCoachRows } from './coaches';

export type BballCoachLeague = 'nba' | 'wnba' | 'mbb' | 'wbb';

const COLLEGE_COACH_LEAGUES: readonly BballCoachLeague[] = ['mbb', 'wbb'];

/** The pros' flag or college's (the pages and the Header entries name it literally; this is the template's copy). */
export function bballCoachFlag(league: BballCoachLeague): 'bball-coaches' | 'bball-college-coaches' {
    return COLLEGE_COACH_LEAGUES.includes(league) ? 'bball-college-coaches' : 'bball-coaches';
}

/**
 * The first season the coach tables hold: the pros' is the site's first (the tables start at 1997); college's is
 * the start of the 2014-2026 range sdv-py's coach cards were validated on, which the NM-0408 backfill wrote.
 */
export const BBALL_COACH_FIRST_SEASON: Record<BballCoachLeague, number> = { nba: 1998, wnba: 1998, mbb: 2014, wbb: 2014 };

/**
 * The coverage notice. The pros credit every regular-season game to the coach a per-game list names (sdv-db's
 * `team_game_head_coach`), except 14 games of 2004 that two Los Angeles Sparks coaches shared and three missing from the WNBA's schedules (2007,
 * 2009 and the 2018 forfeit); a game played
 * since that list was built goes to the coach the staff lists have that day, else to the team's last listed coach. College
 * seasons leave out a team-season whose card record falls short of the team's by more than a game and a loss (mostly a
 * coach change mid-season): 47 of 4,625 MBB and 47 of 4,595 WBB carded team-seasons, 2014-2026 (sdv-db #412 backfill,
 * 2026-12-12). The share is the producer's measurement, quoted, not computed here.
 */
export function bballCoachCoverage(league: BballCoachLeague, careers: boolean): string {
    if (COLLEGE_COACH_LEAGUES.includes(league)) {
        return `A season counts for a head coach only when the card's record agrees with the team's, so most seasons that changed coach mid-way have no row: about 1% of ${league.toUpperCase()} team-seasons are left out${careers ? ', so careers count only the credited games' : ''}.`;
    }
    const shared = league === 'wnba' ? ', except 14 in 2004 when two Los Angeles Sparks coaches shared the job and three the league\'s game files lack' : '';
    const first = league === 'nba' ? '1996-97' : '1997';
    return `Every regular-season game since ${first} counts for the head coach that day${shared}${careers ? '; earlier games are not in these careers' : ''}. A coaching change this season can take a few days to show.`;
}

/**
 * The seasons on the boards whose teams played fewer games than a normal year's (or different numbers of them), said under the
 * heading so a short G column reads as the season's, not the coach's (ACC-2026-0405). Keyed by the season's end year.
 */
const COLLEGE_SHORT_SEASONS: Record<number, string> = {
    2020: 'The 2019-20 season was cut short in March 2020: the NCAA tournament was not played.',
    2021: 'The 2020-21 season started late and many games were cancelled, so teams played very different numbers of games.',
};
const BBALL_SHORT_SEASONS: Record<BballCoachLeague, Record<number, string>> = {
    nba: {
        1999: 'The 1998-99 season was shortened to 50 games a team by the lockout.',
        2012: 'The 2011-12 season was shortened to 66 games a team by the lockout.',
        2020: 'The 2019-20 season was suspended in March 2020 and shortened, so teams played different numbers of games.',
        2021: 'The 2020-21 season was shortened to 72 games a team.',
    },
    wnba: { 2020: 'The 2020 season was shortened to 22 games a team.' },
    mbb: COLLEGE_SHORT_SEASONS,
    wbb: COLLEGE_SHORT_SEASONS,
};
export const bballShortSeason = (league: BballCoachLeague, season: number | null): string | null =>
    (season === null ? null : BBALL_SHORT_SEASONS[league][season] ?? null);

/** The G cell: a season's games coached out of the team's (`70 of 72`), a career's games alone. */
export function bballCoachGames(row: CoachRow): string {
    const games = numericValue(row, 'games'), team = numericValue(row, 'team_games');
    return games === null ? '—' : team === null ? String(games) : `${games} of ${team}`;
}

/** Who names the head coach and what a coach-season covers: the staff files per game for the pros, the NCAA card for college. */
export function bballCoachSourcing(league: BballCoachLeague): { scope: string; source: string; college: boolean; empty: string } {
    return COLLEGE_COACH_LEAGUES.includes(league)
        ? {
            college: true,
            scope: "Every game, postseason included: stats.ncaa.org's roster page names one head coach a season, credited with all of its games.",
            source: 'the stats.ncaa.org roster pages',
            empty: 'College seasons are added once the season ends, after the NCAA tournament.',
        }
        : {
            college: false,
            scope: "Regular season, each coach's own games: a coach who took over mid-season is credited only the games after taking over.",
            source: `the ${league === 'nba' ? 'NBA' : 'WNBA'} staff lists and the dates Wikipedia gives for coaching changes`,
            empty: "It is published once the season's games have been processed.",
        };
}

const col = (key: string, label: string, hover: string, format: CoachBoardColumn['format'], lowerIsBetter = false): CoachBoardColumn => ({ key, label, hover, format, lowerIsBetter });

export const BBALL_COACH_BOARDS: Record<string, CoachBoard> = {
    ratings: {
        slug: 'ratings',
        title: 'Ratings',
        defaultSort: 'net_rtg',
        columns: [
            col('win_pct', 'Win%', 'Share of the games coached that were won', 'pct'),
            col('net_rtg', 'Net', 'Net rating: offensive minus defensive rating, points per 100 possessions', 'num1'),
            col('off_rtg', 'ORtg', 'Offensive rating: points scored per 100 possessions', 'num1'),
            col('def_rtg', 'DRtg', 'Defensive rating: points allowed per 100 possessions; lower is better', 'num1', true),
            // fast is not better: ranked, never shaded
            { ...col('pace', 'Pace', 'Possessions per 48 minutes (40 in the WNBA)', 'num1'), neutral: true },
        ],
    },
    'four-factors': {
        slug: 'four-factors',
        title: 'Four Factors',
        defaultSort: 'efg_pct',
        columns: [
            col('efg_pct', 'eFG%', 'Effective field-goal percentage: (FGM + 0.5 × 3PM) / FGA', 'pct'),
            col('tov_pct', 'TOV%', 'Turnovers per possession; lower is better', 'pct', true),
            col('orb_pct', 'ORB%', 'Offensive rebounds over offensive-rebound chances', 'pct'),
            col('ft_rate', 'FT Rate', 'Free-throw attempts per field-goal attempt', 'num2'),
            col('opp_efg_pct', 'Opp eFG%', 'Opponent effective field-goal percentage; lower is better', 'pct', true),
            col('opp_tov_pct', 'Opp TOV%', 'Opponent turnovers per possession', 'pct'),
            col('opp_orb_pct', 'Opp ORB%', 'Opponent offensive rebounds over their chances; lower is better', 'pct', true),
            col('opp_ft_rate', 'Opp FT Rate', 'Opponent free-throw attempts per field-goal attempt; lower is better', 'num2', true),
        ],
    },
};
export const BBALL_COACH_BOARD_SLUGS = Object.keys(BBALL_COACH_BOARDS);
export const DEFAULT_BBALL_COACH_BOARD = 'ratings';

/** The board for `?board=`, else the default: an own-key lookup, so 'toString' is not a board. */
export function bballCoachBoard(board: string | null | undefined): CoachBoard {
    return board && Object.hasOwn(BBALL_COACH_BOARDS, board) ? BBALL_COACH_BOARDS[board] : BBALL_COACH_BOARDS[DEFAULT_BBALL_COACH_BOARD];
}

/** The sort column: `?sort=` when the board has it, else the board's default. */
export function bballCoachSort(board: CoachBoard, sort: string | null | undefined): CoachBoardColumn {
    return board.columns.find((c) => c.key === sort) ?? board.columns.find((c) => c.key === board.defaultSort)!;
}

/** Every column the boards read, once: the `select` (each metric with its producer rank and percentile). */
export function bballCoachSelect(careers: boolean): string {
    const ids = careers
        ? ['coach_id', 'coach', 'teams', 'seasons', 'first_season', 'last_season']
        : ['season', 'team_id', 'team', 'coach_id', 'coach', 'team_games'];
    const metrics = [...new Set(Object.values(BBALL_COACH_BOARDS).flatMap((b) => b.columns.map((c) => c.key)))];
    return [...ids, 'games', 'wins', 'losses', 'pbp_games', ...metrics.flatMap((m) => [m, `${m}_rank`, `${m}_pct`])].join(',');
}

/**
 * The rows in board order: the producer's cohort (a non-null `win_pct_rank`; every row has a W-L) first, sorted by the
 * column, then the rest below a divider, unranked, as football's partial seasons.
 */
export function splitBballCoachRows<T extends CoachRow>(rows: T[], column: CoachBoardColumn, dir?: CoachSortDir): { qualified: T[]; partial: T[] } {
    const sorted = sortCoachRows(rows, column, dir);
    return {
        qualified: sorted.filter((r) => numericValue(r, 'win_pct_rank') !== null),
        partial: sorted.filter((r) => numericValue(r, 'win_pct_rank') === null),
    };
}
