/** Page-side step of weekly tendencies (/tendencies and /nfl/tendencies, 'football-weekly-tendencies'). */
import type { AstroGlobal } from 'astro';
import { retrieveTendencyGames } from '../resources/weeklyTendencies';
import { conferenceOptions, type ConferenceOption } from '../utils/conferenceFilter';
import { METRIC_YEAR } from '../utils/constants';
import { nflPostseasonWeeks } from '../utils/league';
import {
    TENDENCY_KEYS, TENDENCY_SORTS, moreIsBetter, sortTendencies, tendencyGrid, tendencyShade, tendencyTeams,
    type TendencyRow, type TendencySide, type TendencySort, type TendencyStat, type TendencyTeam, type TendencyWeek,
} from '../utils/weeklyTendencies';
import { failed, held } from './programBoards';

/** The first season each league's log covers. */
export const TENDENCY_FIRST_SEASON = { cfb: 2004, nfl: 2002 } as const;

export interface TendencyBoard {
    weeks: TendencyWeek[]; rows: TendencyRow[];
    /** every team of the season pooled, whatever the filter */
    average: TendencyRow;
    /** the picked team's season, or null on the board */
    team: TendencyTeam | null;
    /** every team of the season, by name */
    teams: TendencyTeam[];
    /** shading among every team's games of the season, and among every team's seasons and last three games */
    shade: { week: (v: number | null) => string | null; season: (v: number | null) => string | null; recent: (v: number | null) => string | null };
}
export interface TendenciesProps {
    league: 'cfb' | 'nfl'; season: number; seasons: number[]; side: TendencySide; stat: TendencyStat; sort: TendencySort;
    conferences: ConferenceOption[]; conference: ConferenceOption | null;
    /** null: the read failed. undefined: the season has no games yet */
    board: TendencyBoard | null | undefined;
}

export async function prepareTendencies(Astro: AstroGlobal, league: 'cfb' | 'nfl'): Promise<TendenciesProps> {
    Astro.locals.league = league;
    const q = Astro.url.searchParams, pick = <T extends string>(of: readonly T[], key: string) => of.find((v) => v === q.get(key)) ?? of[0];
    const seasons = Array.from({ length: METRIC_YEAR - TENDENCY_FIRST_SEASON[league] + 1 }, (_, i) => METRIC_YEAR - i), season = seasons.find((s) => String(s) === q.get('season')) ?? METRIC_YEAR;
    const side = pick<TendencySide>(['offense', 'defense'], 'view'), stat = pick(TENDENCY_KEYS, 'stat'), sort = pick(TENDENCY_SORTS, 'sort');
    const view = { league, season, seasons, side, stat, sort };
    try {
        const read = await retrieveTendencyGames(league, season);
        const conferences = conferenceOptions(read?.teams ?? []), conference = conferences.find((c) => c.slug === q.get('conference')) ?? null;
        const board = held(Astro, read && build());
        return { ...view, conferences, conference, board };
        function build(): TendencyBoard {
            const listed = read!.teams && new Map(read!.teams.map((t) => [t.team_id, { name: t.pos_team ?? `Team ${t.team_id}`, conference: t.conference }]));
            const { teams, weeks } = tendencyTeams(read!.rows, side, listed, league === 'nfl' ? nflPostseasonWeeks(season) : null), rows = tendencyGrid(teams, weeks, stat), better = moreIsBetter(stat, side);
            const [average] = tendencyGrid([{ id: 0, name: 'Average', conference: null, games: teams.flatMap((t) => t.games) }], weeks, stat);
            return {
                weeks, teams, average: { ...average, recent: null, change: null }, team: teams.find((t) => String(t.id) === q.get('team')) ?? null,
                rows: sortTendencies(conference ? rows.filter((r) => r.team.conference === conference.name) : rows, sort, better),
                shade: { week: tendencyShade(rows.flatMap((r) => r.weeks), better), season: tendencyShade(rows.map((r) => r.season), better), recent: tendencyShade(rows.map((r) => r.recent), better) },
            };
        }
    } catch (e) {
        return { ...view, conferences: [], conference: null, board: failed(Astro, `the ${season} ${league} weekly tendencies`, e) };
    }
}
