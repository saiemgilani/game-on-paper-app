import { URLSearchParams } from "node:url";
import { SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_UNRANKED_COLUMNS } from "../../utils/constants";
import { LEAGUES, type League, leagueSource } from '../../utils/league';
import { SPECIAL_TEAMS_COLUMNS } from '../../utils/specialTeamsColumns';
import type { SpecialTeamsRow } from '../../utils/specialTeamsPhase';
import { CFB_FOURTH_DOWN_READS, DVP_METRICS, joinSpecialTeams, pivotDefenseVsPosition, rankCfbFourthDowns, rankNflDriveEfficiency, type BoardTeam, type DriveRow } from './rankings';
import type { SDVTeamSummary } from './summaries';
import { retrieveTeamSummaries } from './seasonSummaries';
import { requestTable, type SdvPin } from './transport';
import type { Row } from './response';

/**
 * One season baseline row from sdv-db `league_averages`: the distribution of a
 * published metric over its entity rows (teams, qualified players, team-games).
 * `qualifier_min` is the per-team-game gate on player rows (14 / 6.25 / 1.875),
 * null on team rows; `sd` is null when `n` is 1.
 */
export interface SDVLeagueAverage {
    season: number
    level: string
    entity: 'team' | 'player'
    category: string
    metric: string
    mean: number | null
    median: number | null
    sd: number | null
    n: number
    qualifier_min: number | null
}

/** an extra table on public boards: a stalled read leaves the average row out instead of holding the page. It bounds the
 *  whole read, the ingest-stamp and cache lookups before the fetch included. */
const LEAGUE_AVERAGES_TIMEOUT_MS = 5_000;
/** Throws on a failed or stalled read, so the page can tell it from a season with no averages ([]) and not cache it
 *  (routes/leaderboards.ts prepareAveragesRead). */
export async function retrieveLeagueAverages(season: number, filters: { entity?: 'team' | 'player'; category?: string; level?: string } = {}, league: League = 'cfb'): Promise<SDVLeagueAverage[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    // the API defaults to 1000 rows; one season across every level can run past that
    const query: Record<string, string> = { season: String(season), limit: '5000' };
    for (const [k, v] of Object.entries(filters)) if (v) query[k] = v;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`league_averages ${season} timed out after ${LEAGUE_AVERAGES_TIMEOUT_MS}ms`)), LEAGUE_AVERAGES_TIMEOUT_MS);
    });
    try {
        const content = await Promise.race([late, requestTable<SDVLeagueAverage>('league_averages', {
            source: leagueSource(league), query: new URLSearchParams(query), cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: LEAGUE_AVERAGES_TIMEOUT_MS,
        })]);
        return content.data;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * CFBE-1g, the 'cfb-drive-efficiency' board: the category's team_summaries columns (points per drive, drives per
 * game, strength faced, each with its producer `_rank`) joined on team_id to cfb.ratings' opponent-adjusted drive
 * rating (`fei_*` and their ranks). Both tables are the season's FBS population, so the join is inner: a team
 * missing from either has no drive rating to show. Nothing is computed here; every value and rank is the API's.
 */
export const DRIVE_RATING_COLUMNS = ['fei_off', 'fei_def', 'fei_net'];

/** A board read's bound: a stalled Data API answer fails the read instead of holding the page. Every team board with a read
 *  of its own (routes/leaderboards.ts prepareTeamBoardRead) is bounded by it (fourth downs by its own CFB_FOURTH_DOWNS_TIMEOUT_MS), so a stall is an empty, uncacheable board (#644).
 *  It bounds the read itself: the ingest-stamp meta check before it (SDV_META_TIMEOUT_MS) adds up to 5 s, so ~20 s worst case. */
export const TEAM_BOARD_TIMEOUT_MS = 10_000;
async function retrieveNflDriveEfficiency(season: number, pin?: SdvPin): Promise<SDVTeamSummary[]> {
    // strict and bounded: a failed, stalled or empty read throws, and the page (routes/leaderboards.ts
    // prepareTeamBoardRead) renders the board empty and uncacheable rather than a board with its points columns blank
    // the pin is team_summaries' own ingest stamp, so only that read carries it (a pin is one table's version)
    const read = (endpoint: string, select: string, p?: SdvPin) =>
        requestTable<DriveRow>(endpoint, {
            source: leagueSource('nfl'), query: new URLSearchParams({ season: String(season), select, limit: '100' }),
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin: p,
        })
            .then((c) => {
                if (!c.data.length) throw new Error(`nfl ${endpoint} ${season} returned no rows`);
                return c.data;
            });
    const [summaries, tendencies] = await Promise.all([
        read('team_summaries', 'team_id,pos_team,season,conference,division,drivesgame_off,drivesgame_off_rank,def_strength_faced,off_strength_faced', pin),
        read('team_tendencies', 'pos_team_id,pts_per_drive,def_pts_per_drive'),
    ]);
    return rankNflDriveEfficiency(summaries, tendencies);
}
export async function retrieveDriveEfficiency(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    if (league === 'nfl') return retrieveNflDriveEfficiency(season, pin);
    const columns = Object.keys(SDV_TEAM_METRIC_CATEGORIES['drive-efficiency']).filter((c) => !DRIVE_RATING_COLUMNS.includes(c));
    const select = ['team_id', ...DRIVE_RATING_COLUMNS, ...DRIVE_RATING_COLUMNS.map((c) => `${c}_rank`)].join(',');
    const [summaries, ratings] = await Promise.all([
        retrieveTeamSummaries({ season, columns, maxLookback: season, league: 'cfb', timeoutMs: TEAM_BOARD_TIMEOUT_MS, ...(pin ? { pin } : {}) }),
        requestTable('ratings', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select, limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS,
        })
            .then((c) => c.data)
            .catch((err: unknown) => { console.error(`ERROR while loading ratings from SDV: ${err}`); return []; }),
    ]);
    const byTeam = new Map(ratings.map((r) => [String(r.team_id), r]));
    return summaries.flatMap((s) => {
        const r = byTeam.get(String(s.team_id));
        return r ? [{ ...s, ...r, team_id: s.team_id }] : [];
    });
}

/** The NFL table ('nfl-defense-vs-position') has the same columns and every team, so it reads with no division filter. */
export async function retrieveDefenseVsPosition(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    const select = ['team_id', 'pos_team', 'conference', 'position_group', ...DVP_METRICS, ...DVP_METRICS.map((m) => `${m}_pct`)].join(',');
    const query = new URLSearchParams({ season: String(season), ...(league === 'cfb' ? { division: 'fbs' } : {}), select, limit: '1000' });
    const content = await requestTable<BoardTeam & Row>('defense_vs_position', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin });
    return pivotDefenseVsPosition(content.data);
}

/**
 * CFBE-5g, the 'cfb-deserved-wins' board: cfb.team_summaries' Paper Index roll-up as published (cfbfastR-cfb-data
 * #138) -- deserved_wins, luck_wins (wins minus deserved), luck_z, the producer ranks of the two luck columns, the
 * games counted, the wins over those games (paper_index_wins, #188) and the season's fit span (train / holdout /
 * out_of_span). The unranked columns select no `_rank` (retrieveTeamSummaries would ask for one, and an unknown column
 * is a 400). The Data API serves paper_index_wins from sdv-db #291 (2026-12-04); a season whose rows were loaded before
 * the producer published it carries a null there, which the board prints as the dash. Nothing is computed here.
 */
// The 'nfl-deserved-wins' board: nfl.team_summaries publishes no paper_index_wins (nor fbs_class). luck_wins is wins
// minus deserved wins over the same games, so the wins are their sum (KC 2025: 8.07 - 2.07 = 6), rounded off the float
// noise; a tie has no Paper Index row, so the count is whole.
export async function retrieveDeservedWins(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    const nfl = league === 'nfl';
    const columns = Object.keys(SDV_TEAM_METRIC_CATEGORIES['deserved-wins']).filter((c) => !(nfl && c === 'paper_index_wins'));
    const select = ['pos_team', 'team_id', 'season', 'conference', 'division', ...(nfl ? [] : ['fbs_class']), 'paper_index_span', ...columns,
        ...columns.filter((c) => !SDV_TEAM_UNRANKED_COLUMNS.includes(c)).map((c) => `${c}_rank`)].join(',');
    try {
        const content = await requestTable<SDVTeamSummary>('team_summaries', {
            source: leagueSource(league), query: new URLSearchParams({ season: String(season), select, limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin,
        });
        const rows = content.data;
        return nfl ? rows.map((r: any) => ({ ...r, paper_index_wins: r.deserved_wins != null && r.luck_wins != null ? Math.round(r.deserved_wins + r.luck_wins) : null })) : rows;
    } catch (err) {
        console.error(`ERROR while loading deserved wins from SDV: ${err}`);
        return [];
    }
}

/** each of the board's two reads gives up after this, and the board says it could not be loaded */
export const CFB_FOURTH_DOWNS_TIMEOUT_MS = 8000;
export async function retrieveCfbFourthDowns(season: number, pin?: SdvPin): Promise<SDVTeamSummary[]> {
    const read = <T = Row>(table: string, select: string[], limit: string, p?: SdvPin) => requestTable<T>(table, {
        source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: select.join(','), limit }),
        cacheTTL: 60 * 60 * 24 * 3, timeoutMs: CFB_FOURTH_DOWNS_TIMEOUT_MS, pin: p,
    })
        .then((c) => c.data)
        .catch((err: unknown) => { console.error(`ERROR while loading ${table} for the ${season} fourth-down board: ${err}`); return []; });
    // the stamp the board shows is team_tendencies' (TeamLeaderboardPage.astro), so only that read is pinned
    const [teams, tendencies] = await Promise.all([
        read<BoardTeam>('team_summaries', ['pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class'], '150'),
        read('team_tendencies', ['pos_team_id', ...CFB_FOURTH_DOWN_READS], '400', pin),
    ]);
    return rankCfbFourthDowns(teams, tendencies);
}

/** ACC-2026-0493, the 'special-teams-board' boards (rankings.ts joinSpecialTeams). Throws when either read fails, stalls or is
 *  empty: the page renders the board empty, says so, and is not cached (routes/leaderboards.ts prepareTeamBoardRead). */
export async function retrieveSpecialTeamsBoard(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    const read = async <T>(table: string, select: string[], p?: SdvPin): Promise<T[]> => {
        const content = await requestTable<T>(table, {
            source: leagueSource(league), query: new URLSearchParams({ season: String(season), select: select.join(','), limit: '200' }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin: p,
        });
        if (!content.data.length) throw new Error(`${league} ${table} ${season} returned no rows`);
        return content.data;
    };
    // the stamp the board shows is special_teams_phase's, so only that read is pinned
    const [teams, phases] = await Promise.all([
        read<BoardTeam>('team_summaries', ['pos_team', 'team_id', 'season', 'conference', 'division', ...(league === 'cfb' ? ['fbs_class'] : [])]),
        read<SpecialTeamsRow>('special_teams_phase', SPECIAL_TEAMS_COLUMNS, pin),
    ]);
    return joinSpecialTeams(teams, phases);
}
