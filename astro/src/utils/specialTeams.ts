/**
 * The Special Teams Leaders boards ('special-teams-leaders', ACC-2026-0450): kicking, punting, kick returns and punt returns,
 * for one season or over every player-season, from sdv-db's `usage_st_*` tables. `?view=` picks the board, `?season=` a season.
 */
import { LEAGUES, leaguePath } from './league';
import { roundNumber } from './misc';
import type { FootballLeague } from './teamLeaders';

type StatFormat = 'int' | 'num1' | 'pct1';
export interface SpecialStat {
    key: string;
    label: string;
    hover: string;
    format: StatFormat;
    /** the count a rate needs behind it before it is ranked: a kicker who went 1 for 1 is not the season's best */
    min?: [column: string, count: number];
}
export interface SpecialBoard { title: string; /** the title before "Leaders", where it differs */ noun?: string; table: string; defaultSort: string; /** a row needs at least one of these to be on the board */ count: string; stats: SpecialStat[] }

const stat = (key: string, label: string, hover: string, format: StatFormat = 'int', min?: SpecialStat['min']): SpecialStat => ({ key, label, hover, format, min });
const returns = (kind: 'kick' | 'punt', min: number): SpecialStat[] => [
    stat(`${kind}_return_yards`, 'Yards', `${kind === 'kick' ? 'Kick' : 'Punt'} return yards`),
    stat(`${kind}_returns`, 'Returns', `${kind === 'kick' ? 'Kickoffs' : 'Punts'} returned`),
    stat(`${kind}_return_avg`, 'Average', 'Yards per return', 'num1', [`${kind}_returns`, min]),
    stat(`${kind}_return_tds`, 'TD', 'Return touchdowns'),
    stat(`${kind}_return_long`, 'Long', 'Longest return'),
    stat(`${kind}_return_epa`, 'Total EPA', 'Expected points added on returns', 'num1'),
];

export const SPECIAL_BOARDS: Record<string, SpecialBoard> = {
    kicking: {
        title: 'Kicking', table: 'usage_st_kickers', defaultSort: 'fg_made', count: 'fg_attempts',
        stats: [
            stat('fg_made', 'FG', 'Field goals made'),
            stat('fg_attempts', 'FG Att', 'Field goals attempted'),
            stat('fg_pct', 'FG%', 'Share of field goals made', 'pct1', ['fg_attempts', 10]),
            stat('fg_50_plus_made', '50+', 'Field goals made from 50 yards or longer'),
            stat('fg_long', 'Long', 'Longest field goal made'),
            stat('fg_epa', 'FG EPA', 'Expected points added on field goals', 'num1'),
            stat('xp_made', 'XP', 'Extra points made', 'int', ['xp_attempts', 1]),
            stat('xp_pct', 'XP%', 'Share of extra points made', 'pct1', ['xp_attempts', 20]),
        ],
    },
    punting: {
        title: 'Punting', table: 'usage_st_punters', defaultSort: 'punt_net_avg', count: 'punts',
        stats: [
            stat('punt_net_avg', 'Net Average', 'Yards per punt, less return yards and touchbacks', 'num1', ['punts', 30]),
            stat('punt_avg', 'Average', 'Yards per punt', 'num1', ['punts', 30]),
            stat('punts', 'Punts', 'Punts'),
            stat('punt_yards', 'Yards', 'Punt yards'),
            stat('punt_inside_20', 'Inside 20', 'Punts that ended inside the 20'),
            stat('punt_inside_20_rate', 'Inside 20%', 'Share of punts that ended inside the 20', 'pct1', ['punts', 30]),
            stat('punt_long', 'Long', 'Longest punt'),
            stat('punt_epa', 'Total EPA', 'Expected points added on punts', 'num1'),
        ],
    },
    'kick-returns': { title: 'Kick Returns', noun: 'Kick Return', table: 'usage_st_returners', defaultSort: 'kick_return_yards', count: 'kick_returns', stats: returns('kick', 15) },
    'punt-returns': { title: 'Punt Returns', noun: 'Punt Return', table: 'usage_st_returners', defaultSort: 'punt_return_yards', count: 'punt_returns', stats: returns('punt', 10) },
};
export const SPECIAL_DEFAULT = 'kicking';
export const SPECIAL_LIMIT = 100;
/** Rows read to list SPECIAL_LIMIT: the API sorts by one column, and 1,139 college kickers share a 100% extra point season (2026-12-22). */
export const SPECIAL_READ = 1500;
/** Longer than any field goal ever made: the college table credits one of 109 yards (2004). */
export const FG_LONG_MAX = 70;

export interface SpecialRow { season: number; player_id: string | number | null; player_name: string; pos_team: string; pos_team_id: string | number; games: number; [stat: string]: string | number | null }
export interface SpecialView { board: string; sort: string; /** null is every season */ season: number | null }

/**
 * A board's seasons. The tables start in 2004 (NFL 2002). Punting starts in 2005 in both: before it the NFL's 200 rows have
 * no distances, and the college feed splits punters over names like "Sam Paulescu  b" (305 of 460 rows without a player).
 */
export const specialSeasons = (league: FootballLeague, board: string): number[] => LEAGUES[league].seasons.filter((s) => s >= (board === 'punting' ? 2005 : league === 'nfl' ? 2002 : 2004));

/** What a URL asks for. The board and stat pick the table and the select, so anything the menus do not list falls back. */
export function parseSpecial(params: URLSearchParams, league: FootballLeague): SpecialView {
    const view = params.get('view') ?? '';
    const board = Object.hasOwn(SPECIAL_BOARDS, view) ? view : SPECIAL_DEFAULT;
    const { stats, defaultSort } = SPECIAL_BOARDS[board];
    const sort = params.get('sort');
    const raw = params.get('season') ?? '';
    const season = /^\d{4}$/.test(raw) && specialSeasons(league, board).includes(Number(raw)) ? Number(raw) : null;
    return { board, sort: stats.some((s) => s.key === sort) ? sort! : defaultSort, season };
}

export function specialPath(league: FootballLeague, { board, sort, season }: SpecialView): string {
    const q = new URLSearchParams();
    if (board !== SPECIAL_DEFAULT) q.set('view', board);
    if (season !== null) q.set('season', String(season));
    if (sort !== SPECIAL_BOARDS[board].defaultSort) q.set('sort', sort);
    const search = q.toString();
    return leaguePath(league, `/leaders/special-teams${search ? `?${search}` : ''}`);
}

/**
 * The feed credits some kicks to no one: "Tigers.", "Tar Heels", "TEAM", "no", "(Punt". A player has an id, or a name of
 * two parts ("Willie Reid", "G.Gano") that is not his team's nickname.
 */
export function isPlayer({ player_id, player_name, pos_team }: SpecialRow): boolean {
    const name = (player_name ?? '').trim().replace(/[.,]$/, '');
    if (!name || /^team$/i.test(name)) return false;
    return player_id !== null || (/\s|^[A-Z][a-z]?\.\S/.test(name) && !(pos_team ?? '').endsWith(name));
}

/** The rows to list: players only, and a tie goes to the most tries. */
export function listedSpecial(rows: SpecialRow[], { board, sort }: SpecialView): SpecialRow[] {
    const { count, stats } = SPECIAL_BOARDS[board];
    const tries = stats.find((s) => s.key === sort)?.min?.[0] ?? count;
    return rows.filter(isPlayer)
        .sort((a, b) => Number(b[sort]) - Number(a[sort]) || Number(b[tries]) - Number(a[tries]))
        .slice(0, SPECIAL_LIMIT);
}

/** A count the source did not record that season, which the table carries as 0: the NFL's extra points before 2005. */
const unrecorded = (league: FootballLeague, season: number, key: string): boolean => league === 'nfl' && season < 2005 && key.startsWith('xp_');

export function formatSpecial(league: FootballLeague, row: SpecialRow, { key, format }: SpecialStat): string {
    const raw = row[key];
    const v = raw === null || raw === undefined ? NaN : Number(raw);
    if (!Number.isFinite(v) || unrecorded(league, row.season, key) || (key === 'fg_long' && v > FG_LONG_MAX)) return '-';
    if (format === 'pct1') return `${roundNumber(v * 100, 1, 1)}%`;
    return format === 'num1' ? roundNumber(v, 1, 1) : Math.round(v).toLocaleString('en-US');
}

/** What the board's numbers miss, measured against the September leaders page (notes/2026-12-22-atlas-leaders-gap, specialcov.py). */
export function specialGaps(league: FootballLeague, { board, season }: SpecialView): string | null {
    const has = (from: number, to: number) => season === null || (season >= from && season <= to);
    const gaps: string[] = [];
    if (league === 'nfl') return board === 'kicking' && has(2002, 2004) ? 'Extra points start in 2005.' : null;
    if (has(2004, 2007)) gaps.push('Totals before 2008 run short because the play-by-play is incomplete.');
    if (board === 'kicking' && has(2008, 2020)) gaps.push('Extra points run short through 2020.');
    if (board === 'kick-returns' && (has(2009, 2013) || has(2018, 2021))) gaps.push('Kick return counts run short in 2009 to 2013 and 2018 to 2021.');
    if (board === 'punt-returns' && has(2004, 2004)) gaps.push('Most 2004 punt returns name no player.');
    if (board === 'punt-returns' && has(2008, 2011)) gaps.push('Punt return counts run short through 2011.');
    if (board.endsWith('returns') && has(2023, 2023)) gaps.push('About half of the 2023 returns are missing.');
    return gaps.join(' ') || null;
}
