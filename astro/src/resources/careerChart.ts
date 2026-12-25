/** The career chart's reads ('bball-career-chart', ACC-2026-0518): one player's every regular season, or every game, and the league's seasons for the closest careers. Strict. */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { type BasketballLeague, leagueSource, type SdvSource } from '../utils/league';
import type { CareerRows } from '../utils/careerChart';
import { CURRENT, type GameRows, LOG_COLS, logGames, stints, type TeamGame } from '../utils/careerGames';
import type { Metric, Source, SourceRow, TableLeague } from '../utils/playerTable';

const TTL = 6 * 60 * 60;
/** One row a season (a team too in the shot zones): past any career. */
const LIMIT = '100';
const TABLE: Record<Source, string> = { advanced: 'player_stats_advanced', base: 'player_stats_base', zones: 'player_shot_zones', impact: 'player_impact' };
/** College's: a different id column in each, and season totals for minutes. */
const COLLEGE: Record<Exclude<Source, 'zones'>, { table: string; id: string; where?: Record<string, string> }> = {
    advanced: { table: 'player_season_box_rates', id: 'athlete_id' }, base: { table: 'shot_season_players', id: 'person_id', where: { is_primary: 'true' } }, impact: { table: 'player_value', id: 'player_id' },
};
/** More games than anyone has played, and than a team plays over any career. */
const GAMES_LIMIT = 2500;
/** Every player-season since 1996-97 is about 15,000 rows. */
const LEAGUE_LIMIT = 50_000;

const read = (source: SdvSource, table: string, query: Record<string, string>, cap?: number) =>
    retrieveRowsFrom<SourceRow>(source, table, cap ? { ...query, limit: String(cap) } : query, TTL, true, NBA_READ_TIMEOUT_MS).then((rows) => {
        if (cap && rows.length >= cap) throw new Error(`${source}.${table} filled its ${cap}-row limit`);
        return rows;
    });

export async function retrieveCareer(league: BasketballLeague, id: string, metric: Metric): Promise<CareerRows> {
    if (league === 'mbb' || league === 'wbb') {
        const own = (source: Exclude<Source, 'zones'>, cols: string[]) => { const t = COLLEGE[source]; return read(leagueSource(league), t.table, { [t.id]: id, ...t.where, select: ['season', ...cols].join(','), limit: LIMIT }); };
        const source = metric.source as Exclude<Source, 'zones'>;
        const [seasons, stat] = await Promise.all([own('advanced', ['minutes', ...(source === 'advanced' ? metric.cols : [])]), source === 'advanced' ? [] : own(source, metric.cols)]);
        return { id, advanced: seasons.map((r) => ({ ...r, gp: 1, min: r.minutes })), stat };
    }
    const season = (source: Source, cols: string[]) => read(source === 'impact' ? BASKETBALL[league].gamesSource : leagueSource(league), TABLE[source],
        { player_id: id, ...(source === 'zones' ? {} : { season_type: 'Regular Season' }), select: [...new Set(['season', ...cols])].join(','), limit: LIMIT });
    const [advanced, stat] = await Promise.all([
        season('advanced', ['age', 'gp', 'min', ...(metric.source === 'advanced' ? metric.cols : [])]),
        metric.source === 'advanced' ? Promise.resolve([]) : season(metric.source, metric.cols),
    ]);
    return { id, advanced, stat };
}

/** Every regular-season game he played, his teams' games in those seasons, and his Current impact by date when it is the stat. */
export async function retrieveCareerGames(league: TableLeague, id: string, metric: Metric): Promise<GameRows> {
    const [rows, current] = await Promise.all([
        read(leagueSource(league), 'player_game_logs', { player_id: id, season_type: 'regular-season', select: LOG_COLS.join(',') }, GAMES_LIMIT),
        metric.key === CURRENT.key ? read(BASKETBALL[league].gamesSource, 'current_impact', { player_id: id, select: 'season,as_of,current_impact' }, GAMES_LIMIT) : [],
    ]);
    const log = logGames(rows), seasons = new Map<number, number[]>();
    for (const s of stints(log)) seasons.set(s.team, [...(seasons.get(s.team) ?? []), s.season]);
    // the WNBA has no team game log: its teams' shooting by game lists the same games
    const [table, only]: [string, Record<string, string>] = league === 'nba' ? ['team_game_logs', { season_type: 'regular-season' }] : ['shot_quality_game', { level: 'team' }];
    const teamGames = new Map(await Promise.all([...seasons].map(async ([team, years]): Promise<[number, TeamGame[]]> => [team,
        (await read(leagueSource(league), table, { team_id: String(team), ...only, season__gte: String(Math.min(...years)), season__lte: String(Math.max(...years)), select: 'season,game_id,game_date' }, GAMES_LIMIT))
            .map((r) => ({ season: Number(r.season), id: String(r.game_id), date: String(r.game_date).slice(0, 10) }))])));
    return { id, log, teamGames, current };
}

/** Every player's every regular season, for utils/closestCareers.ts. */
export async function retrieveLeagueCareers(league: TableLeague): Promise<{ advanced: SourceRow[]; impact: SourceRow[] }> {
    const [advanced, impact] = await Promise.all([
        read(leagueSource(league), TABLE.advanced, { season_type: 'Regular Season', select: 'player_id,season,age,gp,min' }, LEAGUE_LIMIT),
        read(BASKETBALL[league].gamesSource, TABLE.impact, { season_type: 'Regular Season', select: 'player_id,player_name,season,bpm' }, LEAGUE_LIMIT),
    ]);
    return { advanced, impact };
}
