import { URLSearchParams } from 'node:url';
import { SDV_RADAR_COLUMNS, SDV_TEAM_CARD_COLUMNS, SDV_TEAM_METRIC_CATEGORIES } from '../../utils/constants';
import { LEAGUES, type League, leagueSource, teamCategoriesFor } from '../../utils/league';
import type { SDVPlayerSummary, SDVTeamSummary } from './summaries';
import { isEspnAthleteId, isGsisId } from '../../utils/players';
import { SDVRequestError } from './response';
import { readTable, requestTable, type SdvPin } from './transport';

const SDV_MAX_LOOKBACK_YEAR = 2004;

export enum SummaryType {
    OVERALL = 'overall',
    PASSING = 'passing',
    RUSHING = 'rushing',
    RECEIVING = 'receiving'
}

/**
 * `retrieveTeamSummaries`' default columns (it appends each `_rank`): every column
 * the LEAGUE's categories read. The NFL-only categories name columns the cfb table
 * does not have, and one unknown column in `select` is a 400 (every team profile /
 * season team / pregame read went empty).
 */
export function teamSummaryColumns(league: League): string[] {
    return teamCategoriesFor(league).flatMap((p: string) => Object.keys(SDV_TEAM_METRIC_CATEGORIES[p]).concat(SDV_RADAR_COLUMNS[p] ?? []).concat(SDV_TEAM_CARD_COLUMNS[p] ?? []))
}

export interface SDVTeamSummaryRequest {
    season?: number
    week?: number // set to 0 for all weeks
    category?: string
    team_id?: string | number
    columns?: string[]
    fbs_class?: string
    maxLookback?: number // retained for legacy callers; no implicit season substitution
    strict?: boolean
    league?: League
    pin?: SdvPin // a stamped render's pin; see requestTable
    withGames?: boolean // also read valid_games: only 'nfl-pregame-projection' and the team page's 'nfl-projected-schedule' ask, so flag-off reads are unchanged
    timeoutMs?: number // a board read's bound (TEAM_BOARD_TIMEOUT_MS); unset, the read waits as it always has
    extraColumns?: string[] // 'leaderboards-v2': columns selected as they are, with no _rank twin (the producer's <metric>_n)
}
export async function retrieveTeamSummaries({ season, week, fbs_class, category, team_id, columns, strict = false, league = 'cfb', pin, withGames = false, timeoutMs, extraColumns = [] }: SDVTeamSummaryRequest): Promise<SDVTeamSummary[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (!season && !category && !team_id) {
        console.error(`failed to retrieve remote league data, must provide 'year' AND/OR 'type'`)
        return [];
    }

    const payload: Record<string, string> = {};
    let endpoint = "team_summaries";
    if (season) {
        payload["season"] = String(season)
    }

    if (week) {
        if (week > 0) { // sentinel for all weeks
            payload["week"] = String(week)
        }
        endpoint = "team_summaries_weekly"
    }

    if (fbs_class) {
        payload["fbs_class"] = fbs_class
    }

    if (team_id) {
        payload["team_id"] = String(team_id)
    }

    let metrics: string[] = []
    if (columns && columns.length > 0) {
        metrics = columns
    } else if (category) {
        metrics = Object.keys(SDV_TEAM_METRIC_CATEGORIES[category]).concat(SDV_RADAR_COLUMNS[category]).concat(SDV_TEAM_CARD_COLUMNS[category])
    } else {
        metrics = teamSummaryColumns(league)
    }
    const rankedColumns: string[] = metrics.concat(metrics.map(m => `${m}_rank`))

    // withGames: the games behind a rating set the NFL projection's slope (NFL_PREGAME_PREDICTION)
    const selected = [
        'pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class',
        ...(week ? ['week'] : []), ...(withGames ? ['valid_games'] : []),
        ...new Set(rankedColumns), ...extraColumns,
    ];
    payload.select = selected.join(',');
    payload.limit = '150';

    // Until sdv-db #442 deploys, only the full season row contains the Luck columns.
    // Keep strict reads, other boards and arbitrary column lists on the projected API.
    if (league === 'cfb' && category === 'luck' && season && !week && !team_id && !fbs_class && !columns && !strict
        && !withGames && extraColumns.every(k => metrics.some(m => k === m + '_n'))) {
        const source = leagueSource('cfb');
        const started = Date.now();
        const result = await readTable<SDVTeamSummary>(endpoint, {
            source, query: new URLSearchParams(payload), cacheTTL: 60 * 60 * 24 * 3, timeoutMs, pin,
        });
        if (result.kind === 'rows' || result.kind === 'empty') return result.body.data;
        const { error } = result;
        if (!(error instanceof SDVRequestError && error.status === 400 && /unknown select column.*luck_/i.test(error.message))) {
            console.error('CFB Luck projection failed', error);
            return [];
        }
        const budget = () => (timeoutMs ?? 5000) - (Date.now() - started);
        const remaining = budget();
        if (remaining <= 0) return [];
        // An unprojected page may truncate even when count matches the returned rows.
        // Require the same complete roster as the cheap, independently projected season.
        const roster = await requestTable<{ team_id: number | string }>(endpoint, {
            source, query: new URLSearchParams({ season: String(season), limit: '150', select: 'team_id,season' }),
            cacheTTL: 60 * 60, timeoutMs: remaining, pin,
            checkTable: ({ data, count, next }) => next === null && count === data.length && data.length < 150 &&
                data.every(row => row.season === season && Number.isSafeInteger(Number(row.team_id)) && Number(row.team_id) > 0),
        });
        const teams = new Set(roster.data.map(row => String(row.team_id)));
        const timeLeft = budget();
        if (!teams.size || teams.size !== roster.data.length || timeLeft <= 0) return [];
        // One bounded season only. Preserve the broken pin, and project before anything reaches the view.
        const full = await requestTable<SDVTeamSummary & Record<string, unknown>>(endpoint, {
            source, query: new URLSearchParams({ season: String(season), limit: '150' }),
            cacheTTL: 60 * 60, timeoutMs: timeLeft, pin,
            checkTable: ({ data, count, next }) => next === null && count === data.length && data.length === teams.size &&
                new Set(data.map(row => String(row.team_id))).size === teams.size &&
                data.every(row => teams.has(String(row.team_id)) && row.season === season &&
                selected.every(k => Object.hasOwn(row, k)) && metrics.every(k => row[k] === null ||
                    (typeof row[k] === 'number' && row[k] >= 0 && row[k] <= 1))),
        });
        return full.data.map(row => ({
            pos_team: row.pos_team, team_id: row.team_id, season: row.season, conference: row.conference, division: row.division,
            fbs_class: row.fbs_class, ...Object.fromEntries([...rankedColumns, ...extraColumns].map(k => [k, row[k]])),
        }));
    }

    const content = await requestTable<SDVTeamSummary>(endpoint, {
        source: leagueSource(league), query: new URLSearchParams(payload),
        cacheTTL: 60 * 60 * 24 * 3, timeoutMs, pin, strict,
        checkTable: strict ? ({ data }) => data.every(row =>
            selected.every(key => Object.hasOwn(row, key))
            && Number.isSafeInteger(Number(row.team_id)) && Number(row.team_id) > 0
            && (team_id == null || String(row.team_id) === String(team_id))
            && (season == null || Number(row.season) === season)) : undefined,
    });
    return content.data;
}

interface SeasonLeaderQuery {
    sortBy: string;
    league: League;
    limit: number;
    strict: true;
}

/** `filters`: extra equality filters on the table (`{ conference: 'SEC' }`, the conference filter's reads; utils/conferenceFilter.ts). */
export async function retrievePlayerSummaries(season: number, category: SummaryType, team_id?: string | number | null, order?: string | SeasonLeaderQuery, ascending: boolean = false, limit: number = 150, _maxLookback = SDV_MAX_LOOKBACK_YEAR, league: League = 'cfb', pin?: SdvPin, filters?: Record<string, string>): Promise<SDVPlayerSummary[]> {
    const leaders = typeof order === 'object' ? order : undefined;
    const sortBy = typeof order === 'string' ? order : leaders?.sortBy;
    if (leaders) {
        league = leaders.league;
        limit = leaders.limit;
    }
    if (!LEAGUES[league].sdvEnabled) return [];
    if (!season && !category) {
        console.error(`failed to retrieve remote league data, must provide 'year' AND/OR 'type'`)
        return [];
    }

    const payload: Record<string, string> = {};
    if (season) {
        payload["season"] = String(season)
    }

    if (team_id) {
        payload["team_id"] = String(team_id)
    }

    for (const [k, v] of Object.entries(filters ?? {})) {
        payload[k] = v
    }

    if (sortBy) {
        payload["order"] = ((ascending) ? "" : "-") + sortBy
    }

    payload["limit"] = String(limit);

    if (!Object.values(SummaryType).includes(category)) return [];
    const content = await requestTable<SDVPlayerSummary>(category, {
        source: leagueSource(league), query: new URLSearchParams(payload), cacheTTL: 60 * 60 * 24 * 3, pin,
        strict: leaders?.strict,
        // NFL players use GSIS strings, college players have numeric ESPN ids.
        checkTable: leaders ? ({ data }) => data.every(row =>
            (team_id == null || String(row.team_id) === String(team_id))
            && Number(row.season) === season
            && typeof row.plays === 'number' && Number.isFinite(row.plays) && row.plays >= 0
            && (league === 'nfl' ? isGsisId(String(row.player_id)) : isEspnAthleteId(String(row.player_id)))) : undefined,
    });
    return content.data;
}
