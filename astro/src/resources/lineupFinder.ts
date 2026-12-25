/**
 * The reads behind /<league>/lineups/find ('bball-lineup-finder', ACC-2026-0463): one team-season of sdv-db's game_lineups_used, every
 * team's adjusted net rating (team_strength), and the team's games and player names: the pros' from shot_player_games and
 * shot_season_players (stats ids), college's both from ncaa_player_box (stats.ncaa.org contest and player ids). All strict.
 */
import { regularOnly, retrieveSeasonPlayerRows } from './nbaShots';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import { isNcaaDashboards } from '../basketball/dashboards';
import { leagueSource, type BasketballLeague } from '../utils/league';
import { playerNames } from '../utils/lineups';
import type { OpponentRating, Spans, TeamGame, UsedRow } from '../utils/lineupFinder';
import type { LogRow } from '../utils/lineupFinderLog';
import type { TeammateShot } from '../utils/teammateShots';
import { inches, type Build } from '../utils/positionMinutes';
import type { StintRow } from '../utils/rotationMinutes';
import { BASKETBALL } from '../basketball/config';

const TTL = 6 * 60 * 60;
/** The most lineups an NBA team used in 2025-26, playoffs and preseason in, was 2,109. */
const ROW_LIMIT = 6000;
/** Boston's 2025-26 was 4,181 stretches, preseason and playoffs in; twice that and more is a bad filter. */
const STINT_LIMIT = 12000;
/** One side of an NBA team's 2025-26 regular season was at most 8,700 possessions; twice that and more is a bad filter. */
const LOG_LIMIT = 20000;
/** stats.ncaa.org writes 11/08/2025; anything else is an ISO date already. */
const isoDay = (day: string) => day.replace(/^(\d{2})\/(\d{2})\/(\d{4}).*$/, '$3-$1-$2').slice(0, 10);

export interface FinderReads { rows: UsedRow[]; games: TeamGame[]; opponents: OpponentRating[]; names: Map<string, string> }

const reader = (league: BasketballLeague, season: number, teamId: number) => async <T>(table: string, query: Record<string, string>, limit = ROW_LIMIT): Promise<T[]> => {
    const rows = await retrieveRowsFrom<T>(leagueSource(league), table, { season: String(season), ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`${league} ${table} filled its ${limit}-row limit for team ${teamId}`);
    return rows;
};
/** A stats game id's third digit is the season type: 2 is the regular season, all the Lineups tab counts too. */
const counted = <T extends { game_id: string }>(rows: T[], college: boolean) => (college ? rows : rows.filter((r) => r.game_id.charAt(2) === '2'));

/** The team's games with their days, and its players' names, under the producer's own ids. */
export async function retrievePeople(league: BasketballLeague, season: number, teamId: number): Promise<Pick<FinderReads, 'games' | 'names'>> {
    const t = String(teamId), college = isNcaaDashboards(league), read = reader(league, season, teamId);
    if (college) {
        const box = await read<{ contest_id: string | number; game_date: string; home: string; away: string; team: string; player_id: string; clean_name: string | null }>('ncaa_player_box', { team_espn_team_id: t, select: 'contest_id,game_date,home,away,team,player_id,clean_name' });
        return { games: [...new Map(box.map((r) => [String(r.contest_id), { id: String(r.contest_id), date: isoDay(r.game_date), home: r.home === r.team, opponent: r.home === r.team ? r.away : r.home, win: null }])).values()], names: playerNames([], box) };
    }
    const [shots, season_] = await Promise.all([
        read<{ game_id: string; game_date: string; venue: string | null; opponent: string | null; win: boolean | null }>('shot_player_games', { team_id: t, select: 'game_id,game_date,venue,opponent,win' }), retrieveSeasonPlayerRows(season, league)]);
    return { games: [...new Map(shots.map((r) => [r.game_id, { id: r.game_id, date: r.game_date.slice(0, 10), home: r.venue === null ? null : r.venue === 'home', opponent: r.opponent, win: r.win, ...(r.venue === 'neutral' ? { neutral: true } : {}) }])).values()], names: playerNames(season_, []) };
}

/** A team-season's stretches on the floor ('bball-rotation-minutes', ACC-2026-0521). */
export async function retrieveTeamStints(league: BasketballLeague, season: number, teamId: number): Promise<StintRow[]> {
    return counted(await reader(league, season, teamId)<StintRow>('game_stints', { team_id: String(teamId), select: 'game_id,player_id,period,clock_in,clock_out' }, STINT_LIMIT), isNcaaDashboards(league));
}

/**
 * Each player's listed position, height and assist rate, for the minutes by position on the rotation page: the pros' position from ESPN's roster through
 * the id crosswalk and the rest from the league's bio table, both the whole league's; college's from ESPN's roster and the season's box.
 */
export async function retrieveBuilds(league: BasketballLeague, season: number, teamId: number): Promise<Map<string, Build>> {
    const t = String(teamId), read = reader(league, season, teamId);
    if (isNcaaDashboards(league)) {
        const [ids, roster, box] = await Promise.all([
            read<{ ncaa_player_id: string; espn_athlete_id: string | number }>('ncaa_player_crosswalk', { espn_team_id: t, select: 'ncaa_player_id,espn_athlete_id' }),
            read<{ athlete_id: string | number; position_abbreviation: string | null; height: string | null }>('rosters', { team_id: t, select: 'athlete_id,position_abbreviation,height' }),
            read<{ player_id: string; ast: number | null; mins: number | null }>('ncaa_player_box', { team_espn_team_id: t, select: 'player_id,ast,mins' }),
        ]);
        const listed = new Map(roster.map((r) => [String(r.athlete_id), r])), totals = new Map<string, [number, number]>();
        for (const b of box) { const own = totals.get(String(b.player_id)) ?? [0, 0]; totals.set(String(b.player_id), [own[0] + Number(b.ast ?? 0), own[1] + Number(b.mins ?? 0)]); }
        return new Map(ids.map((x) => { const r = listed.get(String(x.espn_athlete_id)), [ast, mins] = totals.get(String(x.ncaa_player_id)) ?? [0, 0]; return [String(x.ncaa_player_id), { position: r?.position_abbreviation ?? null, height: inches(r?.height), assists: mins > 0 ? ast / mins : null }]; }));
    }
    const id = `${league}_player_id`;
    const [positions, bios] = await Promise.all([
        retrieveRowsFrom<Record<string, string | number | null>>(BASKETBALL[league].gamesSource, 'player_crosswalk', { season: String(season), select: `${id},espn_position`, limit: String(ROW_LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS),
        read<{ player_id: string | number; player_height_inches: number | null; ast_pct: number | null }>('player_bio', { season_type: 'Regular Season', select: 'player_id,player_height_inches,ast_pct' }),
    ]);
    const listed = new Map(positions.map((p) => [String(p[id]), p.espn_position === null ? null : String(p.espn_position)]));
    return new Map(bios.map((b) => [String(b.player_id), { position: listed.get(String(b.player_id)) ?? null, height: inches(b.player_height_inches), assists: b.ast_pct }]));
}

export async function retrieveFinder(league: BasketballLeague, season: number, teamId: number): Promise<FinderReads> {
    const t = String(teamId), read = reader(league, season, teamId);
    const [rows, opponents, who] = await Promise.all([
        read<UsedRow>('game_lineups_used', { team_id: t, select: 'game_id,opp_team_id,lineup_id,player_1,player_2,player_3,player_4,player_5,seconds,poss,opp_poss,pts,opp_pts' }),
        read<OpponentRating>('team_strength', { select: 'team_id,adj_net_rtg,adj_net_rtg_rank' }),
        retrievePeople(league, season, teamId),
    ]);
    return { rows: counted(rows, isNcaaDashboards(league)), opponents, ...who };
}

/** Each player's days with the team, from the on/off table: the pros only, since a college roster holds all season. A player without a span has no entry. */
export async function retrieveSpans(league: BasketballLeague, season: number, teamId: number): Promise<Spans> {
    if (isNcaaDashboards(league)) return new Map();
    const rows = await reader(league, season, teamId)<{ player_id: string | number; span_first_date: string | null; span_last_date: string | null }>('player_on_off', { team_id: String(teamId), select: 'player_id,span_first_date,span_last_date' });
    return new Map(rows.flatMap((r) => (r.span_first_date && r.span_last_date ? [[String(r.player_id), [r.span_first_date.slice(0, 10), r.span_last_date.slice(0, 10)] as const] as const] : [])));
}

const five = (side: string, tail = '') => [1, 2, 3, 4, 5].map((i) => `${side}_${i}${tail}`);
/** The most shots an NBA team took in the 2025-26 regular season was 7,648; twice that and more is a bad filter. */
const SHOT_LIMIT = 20000;
/** The team's shots with the five on the floor for each (the pros; utils/teammateShots.ts). */
export const retrieveTeammateShots = (league: BasketballLeague, season: number, teamId: number): Promise<TeammateShot[]> =>
    reader(league, season, teamId)<TeammateShot>('shot_lineups', { team_id: String(teamId), ...regularOnly(league), select: ['game_id,shooter_id,shot_value,made,x_legacy,y_legacy', ...five('off_player')].join(',') }, SHOT_LIMIT);

/**
 * A team-season's possessions, for the filters inside a game (utils/lineupFinderLog.ts): two reads, the team with the ball and without
 * it (college: at home and away), each asking for the team's own five only.
 */
export async function retrieveTeamLog(league: BasketballLeague, season: number, teamId: number): Promise<LogRow[]> {
    const t = String(teamId), read = reader(league, season, teamId);
    if (isNcaaDashboards(league)) {
        const base = 'contest_id,period,poss_num,poss_team,home,pts,is_garbage_time,last_event_time,poss_team_espn_team_id,home_espn_team_id,away_espn_team_id';
        const rows = (await Promise.all((['home', 'away'] as const).map((side) => read<Record<string, unknown>>('ncaa_possessions', { [`${side}_espn_team_id`]: t, select: [base, ...five(side, '_player_id')].join(',') }, LOG_LIMIT)))).flat();
        return rows.map((r) => ({ ...r, game_id: String(r.contest_id) }));
    }
    const base = 'game_id,period,possession_number,offense_team_id,defense_team_id,end_seconds_remaining,fg2m,fg3m,fg3a,ftm,fta,is_garbage_time';
    return (await Promise.all((['offense', 'defense'] as const).map((side) => read<LogRow>('possessions', { [`${side}_team_id`]: t, ...regularOnly(league), select: [base, ...five(side === 'offense' ? 'off_player' : 'def_player')].join(',') }, LOG_LIMIT)))).flat();
}
