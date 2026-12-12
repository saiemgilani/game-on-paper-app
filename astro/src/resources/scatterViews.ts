/**
 * The Data API reads behind BB-G10's scatter views ('bball-impact-scatter', NBA/WNBA; 'bball-college-impact-scatter', MBB/WBB,
 * whose player view reads ncaa_rapm instead, below): the season's `player_impact` rows
 * (the games schema, `nba` / `wnba`, keyed by the stats.nba.com / stats.wnba.com person id) for the player view's impact
 * axes, and the season's `team_strength` rows (`nba_stats` / `wnba_stats`, keyed by the stats team id) for the team view.
 * One season-wide read each, the same URL for every viewer of a season, so one cache entry. Every number is the
 * producer's; the page plots it as read. Reads are strict and bounded by the game page's read timeout, so an outage or a
 * stalled request is the view's "unavailable" line, never an empty league or a held page.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { IMPACT_COLUMNS, TEAM_COLUMNS } from '../nba/scatterMetrics';
import { leagueSource, PRO_LEAGUES, type BasketballLeague } from '../utils/league';

/** The season products move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** An NBA regular season is about 600 player rows, a team table 30; the caps keep a bad filter from paging silently. */
const PLAYER_LIMIT = '1000';
const TEAM_LIMIT = '50';
/** D-I: about 365 rated teams, and per season about 5,600 crosswalk pairs and 5,000 ncaa_rapm rows (2025-26, MBB). */
const COLLEGE_TEAM_LIMIT = '600';
const COLLEGE_PLAYER_LIMIT = '9000';

export type ScatterRow = Record<string, unknown>;

export function retrieveSeasonImpact(league: BasketballLeague, season: number): Promise<ScatterRow[]> {
    // off_poss: the impact axes' possessions bar (impactPossMin)
    const select = ['player_id', 'off_poss', ...Object.values(IMPACT_COLUMNS)].join(',');
    const query = { season: String(season), season_type: 'Regular Season', select, limit: PLAYER_LIMIT };
    return retrieveRowsFrom<ScatterRow>(BASKETBALL[league].gamesSource, 'player_impact', query, TTL, true, NBA_READ_TIMEOUT_MS);
}

export function retrieveSeasonTeamStrength(league: BasketballLeague, season: number): Promise<ScatterRow[]> {
    const select = ['team_id', ...Object.values(TEAM_COLUMNS)].join(',');
    const limit = PRO_LEAGUES.includes(league) ? TEAM_LIMIT : COLLEGE_TEAM_LIMIT;
    return retrieveRowsFrom<ScatterRow>(leagueSource(league), 'team_strength', { season: String(season), select, limit }, TTL, true, NBA_READ_TIMEOUT_MS);
}

/** ncaa_rapm's columns under the names of player_impact's (IMPACT_COLUMNS), so the player view joins them as it does the pros'. */
const NCAA_RAPM_AS: Record<string, string> = { orapm: 'o_rapm', drapm: 'd_rapm', rapm_net: 'rapm' };

/**
 * ACC-2026-0366 ('bball-college-impact-scatter', MBB/WBB): every league-wide `ncaa_rapm` row of the season (unfiltered,
 * so an empty result means the season is not published, not that nobody has reached the impact bar yet), keyed by the stats.ncaa.org player id, re-keyed to the ESPN athlete id the scatter's points carry through the
 * season's `ncaa_player_crosswalk` (BB-D37: a new stats.ncaa.org id every season, so both reads are the season's). Two
 * season-wide reads, the same URLs for every viewer of a season. A player with two pairs (a mid-season transfer) keeps
 * the row with the most offensive possessions. Returned in player_impact's shape (`player_id` = the ESPN id, `off_poss`,
 * `o_rapm`, `d_rapm`, `rapm`): the producer's numbers, renamed only. A row with no matched pair comes back last as
 * `{ player_id: null, off_poss }`, which withImpact matches to nothing.
 */
export async function retrieveCollegeSeasonImpact(league: BasketballLeague, season: number): Promise<ScatterRow[]> {
    const source = leagueSource(league);
    const s = String(season);
    const [pairs, rapm] = await Promise.all([
        retrieveRowsFrom<{ ncaa_player_id: unknown; espn_athlete_id: unknown }>(source, 'ncaa_player_crosswalk',
            { season: s, select: 'ncaa_player_id,espn_athlete_id', limit: COLLEGE_PLAYER_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS),
        retrieveRowsFrom<ScatterRow>(source, 'ncaa_rapm',
            { season: s, estimand: 'league', select: `player_id,off_poss,${Object.keys(NCAA_RAPM_AS).join(',')}`, limit: COLLEGE_PLAYER_LIMIT },
            TTL, true, NBA_READ_TIMEOUT_MS),
    ]);
    // a read that fills its limit may have dropped rows (players shown unrated, or a false 'unmatched'): fail the view instead.
    // 2019-2026 peaks: 5,791 crosswalk pairs, 4,974 ncaa_rapm rows a league-season.
    for (const [table, rows] of [['ncaa_player_crosswalk', pairs], ['ncaa_rapm', rapm]] as const) {
        if (rows.length >= Number(COLLEGE_PLAYER_LIMIT)) throw new Error(`${league} ${season} ${table} filled its ${COLLEGE_PLAYER_LIMIT}-row limit`);
    }
    // both ids compared as strings: ncaa_player_id is text, espn_athlete_id a bigint (resources/ncaaPlayerCrosswalk.ts)
    const espnOf = new Map<string, string>();
    for (const p of pairs) if (p.ncaa_player_id != null && p.espn_athlete_id != null) espnOf.set(String(p.ncaa_player_id), String(p.espn_athlete_id));
    const byEspn = new Map<string, ScatterRow>();
    // an unpaired row stays, with a null id that matches no point: the route tells "not published" (no rows at all) from
    // "nobody shown is rated" (rows, but none paired with a plotted player) by the whole read
    const unpaired: ScatterRow[] = [];
    for (const r of rapm) {
        const espn = espnOf.get(String(r.player_id));
        if (!espn) { unpaired.push({ player_id: null, off_poss: r.off_poss }); continue; }
        const kept = byEspn.get(espn);
        if (kept && Number(kept.off_poss) >= Number(r.off_poss)) continue;
        const row: ScatterRow = { player_id: espn, off_poss: r.off_poss };
        for (const [from, to] of Object.entries(NCAA_RAPM_AS)) row[to] = r[from];
        byEspn.set(espn, row);
    }
    return [...byEspn.values(), ...unpaired];
}
