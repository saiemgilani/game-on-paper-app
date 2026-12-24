/** Page-side step of /<league>/teams/range ('bball-team-range', ACC-2026-0539) and /<league>/teams/betting ('bball-betting-record', ACC-2026-0523): one read of the season's schedule, betting's read of its lines, and its ?by=coach read of the season's head coaches. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, listedSeasons } from '../../basketball/config';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import { leagueSource, PRO_LEAGUES, type BasketballLeague } from '../../utils/league';
import { BET_COLUMNS, coachRuns, gamesByTeam, RANGE_SORTS, RANGE_STATS, rangeOrder, tallyPct, teamBets, teamRange, type BetColumn, type BetLine, type CoachSeasonRow, type GameRow, type LineRow, type RangeLine, type RangeSort, type RangeStat, type TeamGame } from '../../utils/bballTeamGames';
import { seasonCache, setCache, uncacheable } from './cache';

const TTL = 6 * 60 * 60;
/** A men's college season is about 6,300 games. */
const LIMIT = '20000';
const SCHEDULE = 'id,game_date,season_type,type_abbreviation,status_type_completed,home_id,away_id,home_abbreviation,away_abbreviation,home_score,away_score';

interface Common { league: BasketballLeague; seasons: number[]; season: number }
export interface TeamRangeParams extends Common { stat: RangeStat; trim: boolean; sort: RangeSort; rows: { team: Team; line: RangeLine }[] }
export type BetSort = BetColumn | 'edge';
export interface TeamBetsParams extends Common { sort: BetSort; /** a row a head coach's own games, not a team's */ byCoach: boolean; rows: { team: Team; coach?: string; line: BetLine }[] }
export type Prep<T> = { notFound: true } | { unavailable: true } | T;

async function read<T>(league: BasketballLeague, table: string, query: Record<string, string>, source = BASKETBALL[league].gamesSource): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(source, table, { ...query, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= Number(LIMIT)) throw new Error(`${table} reached the ${LIMIT}-row cap: the read is truncated`);
    return rows;
}

async function prepare<T>(Astro: AstroGlobal, league: BasketballLeague, flag: 'bball-team-range' | 'bball-betting-record', build: (season: number, teams: { team: Team; games: TeamGame[] }[]) => Promise<T & { rows: unknown[] }>): Promise<Prep<Common & T>> {
    Astro.locals.league = league;
    if (!isFeatureEnabled(flag, Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const seasons = listedSeasons(league), asked = Number(Astro.url.searchParams.get('season')), season = seasons.includes(asked) ? asked : seasons.at(-1)!;
    try {
        const games = gamesByTeam(await read<GameRow>(league, 'schedule', { season: String(season), select: SCHEDULE }), PRO_LEAGUES.includes(league));
        const teams = teamsThen(league, season).flatMap((team) => { const own = games.get(String(team.espn_id || team.team_id)); return own ? [{ team, games: own }] : []; });
        const built = await build(season, teams);
        // an empty table before the season's first games is not held for the season's window
        if (built.rows.length) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return { league, seasons, season, ...built };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} team games: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}

export function prepareTeamRange(Astro: AstroGlobal, league: BasketballLeague): Promise<Prep<TeamRangeParams>> {
    const q = Astro.url.searchParams;
    const stat = RANGE_STATS.find((s) => s.key === q.get('stat')) ?? RANGE_STATS[0], sort = RANGE_SORTS.find((s) => s === q.get('sort')) ?? 'worst', trim = q.get('trim') === '1';
    return prepare(Astro, league, 'bball-team-range', async (_season, teams) => ({
        stat, sort, trim,
        rows: teams.flatMap(({ team, games }) => { const line = teamRange(games, stat, trim); return line ? [{ team, line }] : []; }).sort((a, b) => rangeOrder(sort, stat)(a.line, b.line) || a.team.name.localeCompare(b.team.name)),
    }));
}

export function prepareTeamBets(Astro: AstroGlobal, league: BasketballLeague): Promise<Prep<TeamBetsParams>> {
    const sort: BetSort = Astro.url.searchParams.get('sort') === 'edge' ? 'edge' : BET_COLUMNS.find((c) => c === Astro.url.searchParams.get('sort')) ?? 'all';
    const value = (l: BetLine) => (sort === 'edge' ? l.edge : tallyPct(l.ats[sort]) ?? -1);
    const byCoach = Astro.url.searchParams.get('by') === 'coach';
    return prepare(Astro, league, 'bball-betting-record', async (season, teams) => {
        const [priced, heads] = await Promise.all([
            read<LineRow>(league, 'game_lines', { season: String(season), select: 'game_id,spread_home_close,ats_result,total_result' }),
            byCoach ? read<CoachSeasonRow>(league, 'coach_seasons', { season: String(season), select: 'team_id,coach_id,coach,games,team_games,wins' }, leagueSource(league)) : [],
        ]);
        const lines = new Map(priced.map((l) => [String(l.game_id), l]));
        const subjects: { team: Team; coach?: string; games: TeamGame[] }[] = byCoach
            ? teams.flatMap(({ team, games }) => coachRuns(games, heads.filter((h) => String(h.team_id) === String(team.team_id))).map((r) => ({ team, coach: r.coach.coach ?? '—', games: r.games })))
            : teams;
        return { sort, byCoach, rows: subjects.flatMap(({ team, coach, games }) => { const line = teamBets(games, lines); return line ? [{ team, ...(coach ? { coach } : {}), line }] : []; }).sort((a, b) => value(b.line) - value(a.line) || b.line.edge - a.line.edge) };
    });
}
