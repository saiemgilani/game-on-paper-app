/**
 * The season tables behind /<nba|wnba>/players/table ('bball-player-table', ACC-2026-0512): the regular season's rows and only the
 * columns the chosen stats read; a table no chosen stat or filter needs is not asked for. All strict.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { boardChecks } from './sdv/rowChecks';
import { BASKETBALL } from '../basketball/config';
import { leagueSource } from '../utils/league';
import { metricOf, type SeasonTables, type Source, type SourceRow, type TableControls, type TableLeague } from '../utils/playerTable';

const TTL = 6 * 60 * 60;
/** A season's players: under 700. */
const LIMIT = 1500;

export async function retrievePlayerTable(league: TableLeague, season: number, c: TableControls): Promise<SeasonTables> {
    const stats = leagueSource(league), games = BASKETBALL[league].gamesSource;
    const read = async (source: typeof stats, table: string, cols: Iterable<string>, extra: Record<string, string> = { season_type: 'Regular Season' }) => {
        const rows = await retrieveRowsFrom<SourceRow>(source, table, { season: String(season), ...extra, select: [...new Set(['player_id', ...cols])].join(','), limit: String(LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.players);
        if (rows.length >= LIMIT) throw new Error(`${league} ${table} ${season} filled its ${LIMIT}-row limit`);
        return rows;
    };
    const cols = (source: Source) => c.metrics.map(metricOf).filter((m) => m.source === source).flatMap((m) => m.cols);
    const when = (source: Source, get: (cols: string[]) => Promise<SourceRow[]>) => { const need = cols(source); return need.length ? get(need) : Promise.resolve([]); };
    const [advanced, base, zones, impact, roles, bio] = await Promise.all([
        read(stats, 'player_stats_advanced', ['player_name', 'team_abbreviation', 'age', 'gp', 'min', ...cols('advanced')]),
        when('base', (k) => read(stats, 'player_stats_base', k)),
        when('zones', (k) => read(stats, 'player_shot_zones', k, {})),
        when('impact', (k) => read(games, 'player_impact', k)),
        // the archetypes are the NBA's: they color the filter's list too, so they are read whether or not one is chosen
        league === 'nba' ? read(stats, 'player_play_styles', ['off_archetype'], {}) : Promise.resolve([]),
        c.height === 'all' ? Promise.resolve([]) : read(stats, 'player_bio', ['player_height_inches']),
    ]);
    return { season, advanced, base, zones, impact, roles, bio };
}
