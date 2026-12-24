/**
 * The pool behind 'cfb-similar-seasons': every college season at one position above the floor. One URL a position, shared by every
 * player page at that position, so the edge holds four of them (about 5,000 rows for receivers, 2,000 for quarterbacks).
 */
import { SIMILAR_FIRST_SEASON, SIMILAR_FLOOR, similarSeasons, type SimilarGroup, type SimilarRead, type SimilarRow } from '../utils/cfbSimilarSeasons';
import { leagueSource } from '../utils/league';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 20000;
const TTL = 24 * 60 * 60;
const USAGE = 'season,player_id,player_name,pos_team_id,pos_team,games,rushes,receptions,rush_yards,receiving_yards,touchdowns,first_down_share,rush_epa';
const PASSING = 'season,player_id,passer_player_name,team_id,pos_team,games,dropbacks,EPAplay,success,comppct,yardsdropback,sacked,pass_int';

async function read(table: string, query: Record<string, string>): Promise<SimilarRow[]> {
    const rows = await retrieveRowsFrom<SimilarRow>(leagueSource('cfb'), table, { ...query, season__gte: String(SIMILAR_FIRST_SEASON), limit: String(LIMIT) }, TTL, true, 8000);
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`${table} reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}

/** Throws on a failed read. */
export async function retrieveSimilarPool(group: SimilarGroup): Promise<SimilarRow[]> {
    const { column, min } = SIMILAR_FLOOR[group];
    if (group !== 'QB') return read('usage_players', { position_group: group, [`${column}__gte`]: String(min), select: USAGE });
    // a quarterback under five rushes counts as none: the read would double for a fraction of a rush a game
    const [passing, rushing] = await Promise.all([
        read('passing', { [`${column}__gte`]: String(min), select: PASSING }),
        read('usage_players', { position_group: 'QB', rushes__gte: '5', select: 'season,player_id,rushes,rush_yards' }),
    ]);
    const runs = new Map<string, SimilarRow>();
    for (const r of rushing) {
        const k = `${r.player_id}:${r.season}`;
        if (Number(r.rushes) > Number(runs.get(k)?.rushes ?? 0)) runs.set(k, r);
    }
    return passing.map((r) => {
        const run = runs.get(`${r.player_id}:${r.season}`);
        return { ...r, player_name: r.passer_player_name, pos_team_id: r.team_id, rushes: run?.rushes ?? 0, rush_yards: run?.rush_yards ?? 0 };
    });
}

/** His season's closest matches. Throws on a failed read. */
export async function retrieveSimilarSeasons(group: SimilarGroup, espnId: string, season: number): Promise<SimilarRead> {
    return { group, found: similarSeasons(await retrieveSimilarPool(group), group, espnId, season) };
}
