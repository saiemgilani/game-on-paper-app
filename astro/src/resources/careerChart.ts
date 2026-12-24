/** One player's every regular season for the career chart ('bball-career-chart', ACC-2026-0518): the advanced table, and the stat's own table when it is another. Strict. */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { leagueSource } from '../utils/league';
import type { CareerRows } from '../utils/careerChart';
import type { Metric, Source, SourceRow, TableLeague } from '../utils/playerTable';

const TTL = 6 * 60 * 60;
/** One row a season (a team too in the shot zones): past any career. */
const LIMIT = '100';
const TABLE: Record<Source, string> = { advanced: 'player_stats_advanced', base: 'player_stats_base', zones: 'player_shot_zones', impact: 'player_impact' };

export async function retrieveCareer(league: TableLeague, id: string, metric: Metric): Promise<CareerRows> {
    const read = (source: Source, cols: string[]) => retrieveRowsFrom<SourceRow>(source === 'impact' ? BASKETBALL[league].gamesSource : leagueSource(league), TABLE[source],
        { player_id: id, ...(source === 'zones' ? {} : { season_type: 'Regular Season' }), select: [...new Set(['season', ...cols])].join(','), limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    const [advanced, stat] = await Promise.all([
        read('advanced', ['age', 'gp', 'min', ...(metric.source === 'advanced' ? metric.cols : [])]),
        metric.source === 'advanced' ? Promise.resolve([]) : read(metric.source, metric.cols),
    ]);
    return { id, advanced, stat };
}
