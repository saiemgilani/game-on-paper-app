import { URLSearchParams } from "node:url";
import { LEAGUES, type League, leagueSource } from '../../utils/league';
import { coachMetricColumns, type CoachRow } from '../../utils/coaches';
import { requestTable } from './transport';

// Three season tables the nfl-data / cfb-data producers build from the same
// play-by-play as team_summaries, sharing one metric vocabulary: team_tendencies
// (season x team), coach_tendencies (season x team x head coach) and
// coach_careers (one row per coach, every season pooled -- no season column).
// Read like team_summaries: `select` only columns known to exist (an unknown
// column is a 400 and an empty page), a multi-day KV TTL, [] on any failure.
// No season fallback loop: a season the tables lack renders as "no data".

const COACH_TENDENCIES_TTL = 60 * 60 * 24 * 3;
// cfb coach_careers has 447 head-coach rows (11-02); 400 silently dropped ~47. The API
// leaves `next` null on a page cut short by `limit`, so a full page counts as truncated.
const COACH_ROW_LIMIT = 2000;

export interface SDVTeamTendency extends CoachRow {
    season: number
    pos_team_id: number | string
    pos_team: string
    games: number
    plays: number
    drives: number
}

export interface SDVCoachTendency extends SDVTeamTendency {
    coach: string
    role: string
}

export interface SDVCoachCareer extends CoachRow {
    coach: string
    role: string
    /** comma-joined team display names */
    teams: string
    seasons: number
    first_season: number
    last_season: number
    games: number
    plays: number
    drives: number
}

const TEAM_TENDENCY_KEYS = ['season', 'pos_team_id', 'pos_team', 'games', 'plays', 'drives'];
const COACH_TENDENCY_KEYS = [...TEAM_TENDENCY_KEYS, 'coach', 'role'];
const COACH_CAREER_KEYS = ['coach', 'role', 'teams', 'seasons', 'first_season', 'last_season', 'games', 'plays', 'drives'];

async function requestTendencyTable<T>(table: string, keys: string[], filters: Record<string, string>, columns: string[] | undefined, league: League, timeoutMs?: number, strict = false, limit = COACH_ROW_LIMIT): Promise<T[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    const metrics = columns && columns.length > 0 ? columns : coachMetricColumns(league);
    const payload: Record<string, string> = {
        ...filters,
        select: [...new Set([...keys, ...metrics])].join(','),
        limit: String(limit),
    };
    try {
        const content = await requestTable<T>(table, {
            source: leagueSource(league), query: new URLSearchParams(payload),
            cacheTTL: COACH_TENDENCIES_TTL, strict, timeoutMs,
        });
        const rows = content.data;
        // a truncated board would rank against a partial field: fail loudly, never rank it
        if (rows.length >= limit) throw new Error(`${rows.length} rows hit the ${limit}-row limit`);
        return rows;
    } catch (err) {
        console.error(`ERROR while loading ${table} from SDV (${JSON.stringify(filters)}): ${err}`);
        // `strict`: the caller must tell a failed read from a team with no rows
        if (strict) throw err;
        return [];
    }
}

export interface SDVSeasonTendencyRequest { season: number; league?: League; columns?: string[] }

export async function retrieveTeamTendencies({ season, league = 'cfb', columns }: SDVSeasonTendencyRequest): Promise<SDVTeamTendency[]> {
    return requestTendencyTable<SDVTeamTendency>('team_tendencies', TEAM_TENDENCY_KEYS, { season: String(season) }, columns, league);
}

/** Head coaches only (`role=HC`); a coordinator row, if the builder ever emits one, never lands on the HC board. */
export async function retrieveCoachTendencies({ season, league = 'cfb', columns }: SDVSeasonTendencyRequest): Promise<SDVCoachTendency[]> {
    return requestTendencyTable<SDVCoachTendency>('coach_tendencies', COACH_TENDENCY_KEYS, { season: String(season), role: 'HC' }, columns, league);
}

/** The team profile waits on this read; past the deadline the page renders without its Head Coaches table. */
export const TEAM_COACH_READ_TIMEOUT_MS = 8000;

/**
 * One team's head-coach seasons, every season (the team profile's Head Coaches table); keys only, no metrics.
 * `null` when the read failed or timed out, so the page can keep that degraded render out of the cache;
 * `[]` is a team with no coach rows.
 */
export async function retrieveTeamCoachSeasons({ team_id, league = 'cfb' }: { team_id: string | number; league?: League }): Promise<SDVCoachTendency[] | null> {
    try {
        // ponytail: `games` stands in for "no metric columns" -- it is already a key, so the select is the keys alone
        return await requestTendencyTable<SDVCoachTendency>('coach_tendencies', COACH_TENDENCY_KEYS, { pos_team_id: String(team_id), role: 'HC' }, ['games'], league, TEAM_COACH_READ_TIMEOUT_MS, true);
    } catch {
        return null; // requestTendencyTable logged it
    }
}

/** Every head-coach season with enough plays for a rank, for the all-time view; throws when the read fails, so an empty board is never shown as the truth. */
export async function retrieveCoachAllSeasons({ league = 'cfb', columns, minPlays }: { league?: League; columns?: string[]; minPlays: number }): Promise<SDVCoachTendency[]> {
    // 2,768 college seasons through 2025 (2026-12-22)
    return requestTendencyTable<SDVCoachTendency>('coach_tendencies', COACH_TENDENCY_KEYS,
        { role: 'HC', season__gte: String(LEAGUES[league].seasons[0]), plays__gte: String(minPlays) }, columns, league, undefined, true, 6000);
}

export async function retrieveCoachCareers({ league = 'cfb', columns }: { league?: League; columns?: string[] } = {}): Promise<SDVCoachCareer[]> {
    return requestTendencyTable<SDVCoachCareer>('coach_careers', COACH_CAREER_KEYS, { role: 'HC' }, columns, league);
}
