import { URLSearchParams } from 'node:url';
import { LEAGUES, type League, leagueSource } from '../../utils/league';
import { LEDGER_COLUMNS, type LedgerRow } from '../../utils/scheduleEffect';
import { PASS_PLAY_COLUMNS, PASS_PLAY_ID_COLUMNS, withTargetAirYards, type PassPlay, type TargetAirYards, type TeamPassPlays } from '../../utils/passDirection';
import { FOURTH_DOWN_COLUMNS, type FourthDownRow } from '../../utils/fourthDownHistory';
import { breakdownColumns, type BreakdownRow } from '../../utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS, type SpecialTeamsRow } from '../../utils/specialTeamsPhase';
import { NFL_RATING_WEEK_COLUMNS, nflRatingWeeks, type RatingWeek } from '../../utils/ratingTrajectory';
import { TEAM_RATING_COLUMNS, TEAM_RATING_WEEK_COLUMNS, type TeamRatingRow } from '../../utils/ratingsShelf';
import { CHARTED_PLAY_COLUMNS, FTN_FIRST_SEASON, TENDENCY_PLAY_COLUMNS, type ChartedPlay, type TeamPlayTendencies, type TendencyPlay } from '../../utils/playTendencies';
import { nflverseTeamAbbr } from '../../utils/teams';
import { seasonRow } from './footballChecks';
import { SDVRequestError } from './response';
import { requestTable } from './transport';

/**
 * B2 ('cfb-schedule-effect') and N2.3 ('nfl-schedule-effect'): one team-season's rows of the producer's adjusted-EPA
 * ledger (sdv-py `cfb_adjusted_epa_ledger`, table `team_adjustment_ledger` in the league's schema: cfb, or nfl from
 * nfl-data's nfl_team_adjustment_ledger). Football only. Null on any failure or a non-array body, so the page drops
 * the panel rather than show a partial sum.
 */
export const TEAM_LEDGER_TIMEOUT_MS = 8000;
export async function retrieveTeamAdjustmentLedger(season: number, teamId: string | number, league: League = 'cfb'): Promise<LedgerRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: LEDGER_COLUMNS.join(',') });
        const content = await requestTable<LedgerRow>('team_adjustment_ledger', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_LEDGER_TIMEOUT_MS,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading team_adjustment_ledger (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-adjusted-breakdowns': one team-season row of the producer's adjusted breakdowns (sdv-py
 * `cfb_adjusted_breakdowns`, table `adjusted_breakdowns`), the table's columns only: `[]` for a team the season does
 * not rate, null on any failure or a non-array body (the page drops the table either way). Football only:
 * 'nfl-team-breakdowns' reads the NFL producer's nfl/adjusted_breakdowns, which publishes fewer breakdowns. `raw` adds the
 * raw values ('cfb-breakdowns-raw').
 */
export const TEAM_BREAKDOWNS_TIMEOUT_MS = 8000;
export async function retrieveTeamAdjustedBreakdowns(season: number, teamId: string | number, league: League = 'cfb', raw = false): Promise<BreakdownRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: breakdownColumns(league, raw).join(',') });
        const check = league === 'nfl' ? seasonRow(season, 'team_id', teamId, breakdownColumns(league)) : undefined;
        const content = await requestTable<BreakdownRow>('adjusted_breakdowns', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_BREAKDOWNS_TIMEOUT_MS,
            checkTable: check,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading adjusted_breakdowns (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-special-teams-phase': one team-season row of the producer's special teams by phase (sdv-py
 * `cfb_special_teams_phase`, table `special_teams_phase`), the table's columns only: `[]` for a team the season does
 * not rate, null on any failure or a non-array body (the page drops the table either way). Football only:
 * 'nfl-special-teams-phase' reads the NFL producer's nfl/special_teams_phase, the same columns.
 */
export const TEAM_SPECIAL_TEAMS_TIMEOUT_MS = 8000;
export async function retrieveTeamSpecialTeamsPhase(season: number, teamId: string | number, league: League = 'cfb'): Promise<SpecialTeamsRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: SPECIAL_TEAMS_COLUMNS.join(',') });
        const check = league === 'nfl' ? seasonRow(season, 'team_id', teamId, SPECIAL_TEAMS_COLUMNS) : undefined;
        const content = await requestTable<SpecialTeamsRow>('special_teams_phase', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_SPECIAL_TEAMS_TIMEOUT_MS,
            checkTable: check,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading special_teams_phase (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-rating-trajectory': one team-season's weekly ratings (the producer's `cfb_ratings_weekly`, table
 * `ratings_weekly`), one row per `through_week`, the chart's columns only: `[]` for a team-season with no rows, null on
 * any failure or a non-array body (the page drops the chart either way). The cache key carries the table's ingest
 * stamp, so a re-ingest is read fresh. 'nfl-rating-trajectory': nfl/ratings_weekly, keyed by the nflverse abbreviation
 * and read as the college rows (utils/ratingTrajectory.ts nflRatingWeeks); an id the team index does not hold is `[]`.
 */
export const TEAM_RATINGS_WEEKLY_TIMEOUT_MS = 8000;
export async function retrieveTeamRatingsWeekly(season: number, teamId: string | number, league: League = 'cfb'): Promise<RatingWeek[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    const nfl = league === 'nfl';
    const team = nfl ? nflverseTeamAbbr(teamId) : String(teamId);
    if (team == null) return [];
    try {
        const query = new URLSearchParams({ season: String(season), team_id: team, select: (nfl ? NFL_RATING_WEEK_COLUMNS : TEAM_RATING_WEEK_COLUMNS).join(',') });
        const options = { source: leagueSource(league), query, cacheTTL: 86_400, strict: true, timeoutMs: TEAM_RATINGS_WEEKLY_TIMEOUT_MS };
        if (nfl) {
            const content = await requestTable<Parameters<typeof nflRatingWeeks>[0][number]>('ratings_weekly', options);
            return nflRatingWeeks(content.data);
        }
        return (await requestTable<RatingWeek>('ratings_weekly', options)).data;
    } catch (e) {
        console.error(`ERROR while loading ratings_weekly (${season} ${teamId}): ${e}`);
        return null;
    }
}

export const TEAM_RATINGS_LIMIT = 500;
/**
 * 'cfb-ratings-shelf': one team's row of a season of `cfb/ratings`; undefined when the season has none for it, null on a failure or a
 * truncated page. The whole season is read (about 135 short rows), so every team page of a season shares one entry.
 */
export async function retrieveTeamRatingRow(season: number, teamId: string | number): Promise<TeamRatingRow | null | undefined> {
    try {
        const { data, next } = await requestTable<TeamRatingRow>('ratings', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: TEAM_RATING_COLUMNS.join(','), limit: String(TEAM_RATINGS_LIMIT) }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_LEDGER_TIMEOUT_MS,
        });
        if (next || data.length >= TEAM_RATINGS_LIMIT) throw new Error('truncated');
        return data.find((r) => String(r.team_id) === String(teamId));
    } catch (e) {
        console.error(`ERROR while loading ratings (${season}): ${e instanceof SDVRequestError ? `status ${e.status}` : e}`);
        return null;
    }
}

export const TEAM_PASS_PLAYS_TIMEOUT_MS = 8000;
// a team-season is ~300-550 attempts a side; a full page means the read was cut short
export const TEAM_PASS_PLAYS_LIMIT = 3000;

/**
 * 'team-pass-direction': one team-season's pass attempts from the pbp table, its own (`off`, `pos_team_id`) and its
 * opponents' (`def`, `def_pos_team_id`), carrying only `PASS_PLAY_COLUMNS`. Null on any failure, a timeout or a
 * truncated page included, so the page drops the panel rather than chart part of a season. The cache key carries the
 * pbp ingest stamp, so a re-ingest is read fresh. 'nfl-pass-direction': the NFL reads espn_pbp, the ESPN-shaped table
 * built like the college pbp (ESPN team ids, the same columns), as retrieveTeamFourthDowns does; nfl/pbp is the
 * nflverse mirror, with no pos_team_id.
 *
 * 'nfl-target-depth' (`targetDepth`, NFL only): espn_pbp has air yards on completions only, so a second read a side
 * takes every target's from nfl/pbp and `withTargetAirYards` puts them on the same plays, with `targetAir` true. That
 * read failing, or returning rows that match no attempt on a side, returns the plays as they are without it, so the
 * panel loses its aDOT column and nothing else.
 */
export async function retrieveTeamPassPlays(season: number, teamId: string | number, league: League = 'cfb', targetDepth = false): Promise<TeamPassPlays | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    const team = targetDepth && league === 'nfl' ? nflverseTeamAbbr(teamId) : null;
    const airRead = team === null ? null : Promise.all([readTargetAirYards(season, 'posteam', team), readTargetAirYards(season, 'defteam', team)]).catch((e) => {
        // the status, not the error itself: its message is the API's response body
        console.error(`ERROR while loading target air yards (${season} ${team}): ${e instanceof SDVRequestError ? `status ${e.status}` : e}`);
        return null;
    });
    try {
        const [off, def, air] = await Promise.all([readPassPlays(season, 'pos_team_id', teamId, league, team !== null), readPassPlays(season, 'def_pos_team_id', teamId, league, team !== null), airRead]);
        if (!air) return { off, def };
        const joined = { off: withTargetAirYards(off, air[0]), def: withTargetAirYards(def, air[1]) };
        if (joined.off === null || joined.def === null) {
            console.error(`ERROR: no play of ${season} ${team} matched its target air yards`);
            return { off, def };
        }
        return { off: joined.off, def: joined.def, targetAir: true };
    } catch (e) {
        console.error(`ERROR while loading pass plays (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'player-pass-direction': one passer's season of pass attempts (`passer_player_id`, his ESPN athlete id in both the
 * college pbp and the NFL's espn_pbp), the same read and the same null-on-failure contract as retrieveTeamPassPlays.
 */
export async function retrievePlayerPassPlays(season: number, espnId: string | number, league: League = 'cfb'): Promise<PassPlay[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        return await readPassPlays(season, 'passer_player_id', espnId, league);
    } catch (e) {
        console.error(`ERROR while loading a passer's pass plays (${season} ${espnId}): ${e}`);
        return null;
    }
}

/**
 * The NFL's per-game ESPN tables (espn_pbp, adv_player_usage) carry preseason games in the season under way (2026: 49 of
 * them, `season_type` 1; none in the 2002-2025 seasons read 2026-12-22), and every season number built from them is the
 * regular season and postseason, so those reads take 2 and up.
 */
export const NFL_NO_PRESEASON = { season_type__gte: '2' };

/** one page of pass attempts keyed on `key`; throws on a failure or a truncated page */
async function readPassPlays(season: number, key: 'pos_team_id' | 'def_pos_team_id' | 'passer_player_id', id: string | number, league: 'cfb' | 'nfl', withIds = false): Promise<PassPlay[]> {
    const query = new URLSearchParams({ season: String(season), [key]: String(id), pass_attempt: 'true', ...(league === 'nfl' ? NFL_NO_PRESEASON : {}), select: (withIds ? [...PASS_PLAY_COLUMNS, ...PASS_PLAY_ID_COLUMNS] : PASS_PLAY_COLUMNS).join(','), limit: String(TEAM_PASS_PLAYS_LIMIT) });
    const content = await requestTable<PassPlay>(league === 'nfl' ? 'espn_pbp' : 'pbp', {
        source: leagueSource(league), query,
        cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_PASS_PLAYS_TIMEOUT_MS,
    });
    // a continuation page, or a full page (the API leaves `next` null on a page cut short by `limit`), is truncated
    if (content.next || content.data.length >= TEAM_PASS_PLAYS_LIMIT) throw new Error(`more rows than one ${TEAM_PASS_PLAYS_LIMIT}-row page for ${key}=${id}`);
    return content.data;
}

/** one side's nflverse air yards (nfl/pbp, no preseason in it), under readPassPlays' rules; `team` is the nflverse key, one per franchise in every season */
async function readTargetAirYards(season: number, key: 'posteam' | 'defteam', team: string): Promise<TargetAirYards[]> {
    // pass_attempt is a number in this table, not espn_pbp's boolean
    const query = new URLSearchParams({ season: String(season), [key]: team, pass_attempt: '1', select: 'game_id,play_id,air_yards', limit: String(TEAM_PASS_PLAYS_LIMIT) });
    const content = await requestTable<TargetAirYards>('pbp', {
        source: leagueSource('nfl'), query,
        cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_PASS_PLAYS_TIMEOUT_MS,
    });
    if (content.next || content.data.length >= TEAM_PASS_PLAYS_LIMIT) throw new Error(`more rows than one ${TEAM_PASS_PLAYS_LIMIT}-row page for ${key}=${team}`);
    return content.data;
}

export const TEAM_PLAY_TENDENCIES_TIMEOUT_MS = 8000;
// every play of a team's games, both sides, is ~3,000 rows; "LA" also matches the Chargers' LAC (6,383 rows in 2025)
export const TEAM_CHARTED_PLAYS_LIMIT = 10_000;

/**
 * 'nfl-team-tendencies': one NFL team-season's regular-season plays from nfl/pbp (the nflverse mirror), its own (`off`)
 * and its opponents' (`def`), and from 2022 FTN's charting of the same games. Null when a play read fails, a timeout or a
 * truncated page included, so the page drops the panel; a failed charting read is `charted: null`, and the panel loses
 * only the charted rows. Empty for a team id the index does not hold.
 */
export async function retrieveTeamPlayTendencies(season: number, teamId: string | number): Promise<TeamPlayTendencies | null> {
    if (!LEAGUES.nfl.sdvEnabled) return null;
    const team = nflverseTeamAbbr(teamId);
    if (team === null) return { off: [], def: [], charted: [] };
    // the status, not the error itself: its message is the API's response body
    const failed = (what: string) => (e: unknown) => {
        console.error(`ERROR while loading ${what} (${season} ${team}): ${e instanceof SDVRequestError ? `status ${e.status}` : e}`);
        return null;
    };
    const plays = (key: 'posteam' | 'defteam') => readWholePage<TendencyPlay>('pbp', { season: String(season), [key]: team, season_type: 'REG', select: TENDENCY_PLAY_COLUMNS.join(',') }, TEAM_PASS_PLAYS_LIMIT);
    const [sides, charted] = await Promise.all([
        Promise.all([plays('posteam'), plays('defteam')]).catch(failed('play tendencies')),
        season < FTN_FIRST_SEASON ? [] : readWholePage<ChartedPlay>('ftn_charting', { season: String(season), nflverse_game_id__like: `%${team}%`, select: CHARTED_PLAY_COLUMNS.join(',') }, TEAM_CHARTED_PLAYS_LIMIT).catch(failed('FTN charting')),
    ]);
    return sides && { off: sides[0], def: sides[1], charted };
}

/** an NFL table's rows for `params`, all on one page; throws on a failure or a truncated page */
async function readWholePage<T>(table: string, params: Record<string, string>, limit: number): Promise<T[]> {
    const content = await requestTable<T>(table, {
        source: leagueSource('nfl'), query: new URLSearchParams({ ...params, limit: String(limit) }),
        cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_PLAY_TENDENCIES_TIMEOUT_MS,
    });
    if (content.next || content.data.length >= limit) throw new Error(`more rows than one ${limit}-row page of ${table}`);
    return content.data;
}

export const TEAM_FOURTH_DOWNS_TIMEOUT_MS = 8000;
// a team-season is ~60-120 graded fourth downs (penalty replays included); a full page means the read was cut short
export const TEAM_FOURTH_DOWNS_LIMIT = 1000;

/**
 * 'gop-plus': one team-season's graded fourth downs on offense from the pbp table (start.down 4 with a
 * fourth_down_recommendation, the plays the game page's Fourth Down Bot card grades), carrying only
 * `FOURTH_DOWN_COLUMNS`. The NFL reads espn_pbp ('nfl-fourth-down'): nfl/pbp is the nflverse mirror and has no bot
 * columns, while espn_pbp is the ESPN-shaped table built like the college pbp. Null on any failure, a timeout or a
 * truncated page included, so the page says so rather than list part of a season.
 */
export async function retrieveTeamFourthDowns(season: number, teamId: string | number, league: League = 'cfb'): Promise<FourthDownRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    const query = new URLSearchParams({
        season: String(season), pos_team_id: String(teamId), 'start.down': '4', fourth_down_recommendation__isnull: 'false',
        ...(league === 'nfl' ? NFL_NO_PRESEASON : {}),
        select: FOURTH_DOWN_COLUMNS.join(','), limit: String(TEAM_FOURTH_DOWNS_LIMIT),
    });
    try {
        const content = await requestTable<FourthDownRow>(league === 'nfl' ? 'espn_pbp' : 'pbp', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_FOURTH_DOWNS_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= TEAM_FOURTH_DOWNS_LIMIT) throw new Error(`more rows than one ${TEAM_FOURTH_DOWNS_LIMIT}-row page for team_id=${teamId}`);
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading fourth downs (${season} ${teamId}): ${e}`);
        return null;
    }
}
