/**
 * The Data API reads behind the team page's schedule context and rotation (BB-G53, behind 'bball-schedule-context',
 * inside 'bball-team-season'). Three reads beside the season block's, each optional:
 * - `game_lines` (BB-D33): the season's closing spread and ATS result per ESPN game. It carries no team ids, so it is one
 *   season-wide read with a fixed select, shared by every team page of the league (MBB ~5,500 rows of three columns).
 * - `team_strength` (BB-D19): every team's adjusted net rating and rank, the opponent-strength column. The pros key it by
 *   the stats.nba.com / stats.wnba.com id, mapped here to ESPN's; college is ESPN-keyed.
 * - `player_box`: the team's minutes and starts per game, the rotation strip (the pros' regular season, as the block).
 * - `rated_priors` (sdv-py#1193, sdv-db#229; the game page's pregame projection): each game's projected home margin by
 *   ESPN game id in all four leagues, one season-wide read like the lines (MBB 6,318 rows in 2025-26). The pros read the
 *   rated prior's (`wp_prior_exp_home_margin`, BB-D25, sdv-db#236), the number the pregame card shows; college the row's. Each
 *   league's result column grades the margin its page shows: the pros' `wp_prior_result_vs_proj` (ACC-2026-0292), college's
 *   `result_vs_proj` (sdv-db#418). Until the pros' table has its column the API answers 400 to it: the read is made again
 *   without it, and the result is counted from the score (utils/bballScheduleContext.ts teamProj).
 * A failed read is null (its columns are left out) and the page is not cached.
 */
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, leagueSource, type BasketballLeague, type SdvSource } from '../utils/league';

/** The season products move once a day, the games with the nightly ingest: the season pages' window. */
const TTL = 6 * 60 * 60;
/** One season's games: MBB 5,435 lined and 6,318 rated in 2025-26, the most of the four leagues. */
const LINES_LIMIT = '8000';
/** Every rated team: 365 MBB teams in 2025-26, 30 / 15 pro. */
const STRENGTH_LIMIT = '1000';
/** One team-season's player rows: ~82 games x ~15 players (NBA), with room for a long college season. */
const BOX_LIMIT = '3000';

export type AtsResult = 'home' | 'away' | 'push';
export interface LineRow { game_id: number | string; spread_home_close: number | null; ats_result: AtsResult | null }
/** `margin`: the projected home margin (the pros' wp_prior_exp_home_margin, college exp_home_margin); `teamHome`: the producer has
 *  this team at home; `result`: the producer's result against that margin, null until it has the final (or the column). */
export interface ProjRow { margin: number; teamHome: boolean; result: AtsResult | null }
export interface OppStrength { rating: number | null; rank: number | null }
export interface RotationBoxRow {
    game_id: number | string;
    athlete_id: number | string;
    athlete_short_name: string | null;
    minutes: number | string | null;
    starter: boolean | string | null;
    did_not_play: boolean | string | null;
}

export interface ScheduleContextReads {
    /** by ESPN game id; null: the read failed */
    lines: Map<string, LineRow> | null;
    /** by ESPN team id; null: the read failed */
    strength: Map<string, OppStrength> | null;
    /** null: the read failed */
    box: RotationBoxRow[] | null;
    /** by ESPN game id; null: the read failed */
    proj: Map<string, ProjRow> | null;
}

const settled = <T>(r: PromiseSettledResult<T>, what: string): T | null => {
    if (r.status === 'fulfilled') return r.value;
    console.error(`ERROR while loading the schedule context's ${what}: ${r.reason}`);
    return null;
};

/** The API's answer for a pro table loaded before the result column: it is named in the list of unknown columns. */
const NO_RESULT = /unknown select column\(s\) \[[^\]]*'wp_prior_result_vs_proj'/;

async function retrieveProjections(source: SdvSource, season: string, columns: string, result: string): Promise<Record<string, number | string | null>[]> {
    const read = (select: string) => retrieveRowsFrom<Record<string, number | string | null>>(source, 'rated_priors', { season, select, limit: LINES_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    try {
        return await read(`${columns},${result}`);
    } catch (e: any) {
        if (e?.status === 400 && NO_RESULT.test(String(e.message))) return read(columns);
        throw e;
    }
}

function validId(id: unknown): boolean {
    return (typeof id === 'number' || (typeof id === 'string' && /^[1-9]\d*$/.test(id)))
        && Number.isSafeInteger(Number(id)) && Number(id) > 0;
}

// A missing margin must not become a pick'em. A missing home team is not an away assignment.
function projectionMargin(value: unknown): number | null {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

export async function retrieveScheduleContext(league: BasketballLeague, season: number, espnId: number): Promise<ScheduleContextReads> {
    const s = String(season);
    const games = BASKETBALL[league].gamesSource;
    const pro = PRO_LEAGUES.includes(league);
    const margin = pro ? 'wp_prior_exp_home_margin' : 'exp_home_margin';
    const result = pro ? 'wp_prior_result_vs_proj' : 'result_vs_proj';
    const [lines, strength, box, proj] = await Promise.allSettled([
        retrieveRowsFrom<LineRow>(games, 'game_lines', { season: s, select: 'game_id,spread_home_close,ats_result', limit: LINES_LIMIT }, TTL, true),
        retrieveRowsFrom<{ team_id: number | string; adj_net_rtg: number | null; adj_net_rtg_rank: number | null }>(leagueSource(league), 'team_strength',
            { season: s, select: 'team_id,adj_net_rtg,adj_net_rtg_rank', limit: STRENGTH_LIMIT }, TTL, true),
        retrieveRowsFrom<RotationBoxRow>(games, 'player_box',
            { season: s, team_id: String(espnId), ...(pro ? { season_type: '2' } : {}), select: 'game_id,athlete_id,athlete_short_name,minutes,starter,did_not_play', limit: BOX_LIMIT }, TTL, true),
        retrieveProjections(games, s, `game_id,home_team_id,${margin}`, result),
    ]);
    const projRows = settled(proj, 'projections');
    const lineRows = settled(lines, 'game lines');
    const strengthRows = settled(strength, 'team strength');
    // the pros' team_strength is keyed by the stats id: the page's games and opponents are ESPN's
    const espnOf = (id: number | string) => (pro ? BASKETBALL[league].teams.inSeason(Number(id), season)?.espn_id : Number(id));
    return {
        lines: lineRows && new Map(lineRows.map((r) => [String(r.game_id), r])),
        strength: strengthRows && new Map(strengthRows.flatMap((r) => {
            const e = espnOf(r.team_id);
            return e ? [[String(e), { rating: r.adj_net_rtg, rank: r.adj_net_rtg_rank }] as const] : [];
        })),
        box: settled(box, 'player box'),
        proj: projRows && new Map(projRows.flatMap((r) => {
            const value = projectionMargin(r[margin]);
            if (value === null || !validId(r.game_id) || !validId(r.home_team_id)) return [];
            const grade = r[result];
            return [[String(r.game_id), {
                margin: value,
                teamHome: Number(r.home_team_id) === espnId,
                result: grade === 'home' || grade === 'away' || grade === 'push' ? grade : null,
            }] as const];
        })),
    };
}
