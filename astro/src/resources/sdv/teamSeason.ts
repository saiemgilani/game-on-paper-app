import { ALL_TIME_TIMEOUT_MS } from './playerBoards';
import { URLSearchParams } from "node:url";
import { LEAGUES, type League, leagueSource } from '../../utils/league';
import { conferenceOptions, NFL_FILTER_OPTIONS, type ConferenceOption } from '../../utils/conferenceFilter';
import { FPI_WEEK_COLUMNS, type FpiWeek } from '../../utils/pregameModels';
import { LADDER_FIRST_SEASON, LADDER_SELECT, type LadderTeamRow } from '../../utils/conferenceLadder';
import type { SDVCfbRating } from './predictions';
import { requestTable, type SdvPin } from './transport';

const CONFERENCES_TIMEOUT_MS = 8000;
/**
 * The conferences a season's FBS teams played in, from that season's team_summaries (each row
 * carries its team's conference in that season): the options of the leaderboards' conference filter.
 * The NFL's are fixed (NFL_FILTER_OPTIONS), so they need no read ('nfl-leaderboard-division-filter').
 */
export async function retrieveSeasonConferences(season: number, league: League = 'cfb'): Promise<ConferenceOption[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (league === 'nfl') return NFL_FILTER_OPTIONS;
    const query = new URLSearchParams({ season: String(season), select: 'team_id,conference', limit: '500' });
    try {
        // a season's membership is fixed once its first game is ingested, so the KV entry's 3 days cannot go stale
        const content = await requestTable<{ team_id: number; conference: string }>('team_summaries', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 3, timeoutMs: CONFERENCES_TIMEOUT_MS });
        return conferenceOptions(content.data);
    } catch (err) {
        // no options: the board renders unfiltered (a ?conference= is ignored), never an error page
        console.error(`ERROR while loading the ${season} conference list from SDV: ${err}`);
        return [];
    }
}

/**
 * CFBE-6, the conference ladder (and TFD-4, the conference hub): every FBS team-season since LADDER_FIRST_SEASON with
 * its name, its conference IN THAT SEASON and the three opponent-adjusted EPA/play ratings with their national ranks
 * (LADDER_SELECT), in one read of team_summaries with no season filter (about 2,900 rows in 2026). `null` when the read
 * failed or came back empty, so the page says so instead of drawing an empty ladder; an empty answer is held a minute,
 * not three days, so one bad moment of the API does not stick.
 */
export const LADDER_READ_LIMIT = 5000;
export async function retrieveConferenceLadderRows(pin?: SdvPin): Promise<LadderTeamRow[] | null> {
    const query = new URLSearchParams({ season__gte: String(LADDER_FIRST_SEASON), division: 'fbs', select: LADDER_SELECT, order: 'season', limit: String(LADDER_READ_LIMIT) });
    try {
        const ttl = (c: { data?: unknown[] }) => (c?.data?.length ? 60 * 60 * 24 * 3 : 60);
        const content = await requestTable<LadderTeamRow>('team_summaries', { source: leagueSource('cfb'), query, cacheTTL: ttl, strict: true, timeoutMs: ALL_TIME_TIMEOUT_MS, pin });
        const rows: LadderTeamRow[] | null = content.data.length > 0 ? content.data : null;
        if (rows && rows.length >= LADDER_READ_LIMIT) console.warn(`the conference ladder read hit its ${LADDER_READ_LIMIT}-row limit: raise LADDER_READ_LIMIT`);
        return rows;
    } catch (err) {
        console.error(`ERROR while loading the conference ladder from SDV: ${err}`);
        return null;
    }
}

/**
 * Every team's colours, keyed by team id (the chart builder's player dots): one read of team_info,
 * cached a week as the single-team read is. A failed read is no colours (the dots draw in the theme colour).
 */
export async function retrieveTeamColors(league: League = 'cfb'): Promise<Record<string, { color: string | null; alt_color: string | null }>> {
    if (!LEAGUES[league].sdvEnabled) return {};
    const query = new URLSearchParams({ select: 'team_id,color,alt_color', limit: '2000' });
    try {
        const content = await requestTable<{ team_id: number; color: string | null; alt_color: string | null }>('team_info', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 7 });
        return Object.fromEntries(content.data.map((t) => [String(t.team_id), { color: t.color, alt_color: t.alt_color }]));
    } catch (err) {
        console.error(`ERROR while loading ${league} team colours from SDV: ${err}`);
        return {};
    }
}

const CFB_RATINGS_TIMEOUT_MS = 8000;
/** One season of cfb.ratings, the totals model's inputs; null when the read fails or comes back cut short (the page
 *  then says the score is unavailable and is not cached), [] when the season has no rows. */
export async function retrieveCfbRatings(season: number): Promise<SDVCfbRating[] | null> {
    try {
        const content = await requestTable<SDVCfbRating>('ratings', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: 'team_id,adj_off_epa,adj_def_epa,games,off_pace', limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: CFB_RATINGS_TIMEOUT_MS,
        });
        // a partial season would skew the league-average pace, so it counts as no read
        return !content.next ? content.data : null;
    } catch (err) {
        console.error(`ERROR while loading cfb ratings ${season}: ${err}`);
        return null;
    }
}

/**
 * One team-season of cfb.team_talent ('pregame-talent'): the talent composite (the last four recruiting classes weighted
 * by stars, sdv-py cfb_roster_talent) and the blue-chip ratio (the share of four- and five-star recruits in those
 * classes). Each rank is 1 + the season's teams above, and `_tied` says another team shares the value (two thirds of the
 * table have a ratio of 0). The table's own talent_rank is a dense rank, which counts distinct values, so it is not read.
 */
export interface SDVTeamTalent {
    team_id: number
    talent_composite: number | null, talent_composite_rank: number | null, talent_composite_tied: boolean
    blue_chip_ratio: number | null, blue_chip_ratio_rank: number | null, blue_chip_ratio_tied: boolean
}
const TEAM_TALENT_LIMIT = 1000;
const TEAM_TALENT_TIMEOUT_MS = 5_000; // an extra table: a stalled read leaves it out instead of holding the page

/**
 * cfb.team_talent for the given teams in one season, keyed by team id; a team with no row is absent. The whole season is
 * read (about 320 rows, every division) so every game that season shares one cached read and both columns can be ranked.
 * Null when the read fails or fills its limit (the API cuts there and still answers `next: null`).
 */
export async function retrieveTeamTalent({ season, team_ids }: { season: number, team_ids: (string | number)[] }): Promise<Record<string, SDVTeamTalent> | null> {
    try {
        const content = await requestTable('team_talent', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: 'team_id,talent_composite,blue_chip_ratio', limit: String(TEAM_TALENT_LIMIT) }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_TALENT_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= TEAM_TALENT_LIMIT) return null;
        const rows = content.data as { team_id: number, talent_composite: number | null, blue_chip_ratio: number | null }[];
        const ranked = (key: 'talent_composite' | 'blue_chip_ratio', value: number | null) => typeof value === 'number'
            ? { rank: 1 + rows.filter((r) => typeof r[key] === 'number' && r[key]! > value).length, tied: rows.filter((r) => r[key] === value).length > 1 }
            : { rank: null, tied: false };
        const wanted = new Set(team_ids.map(String));
        const out: Record<string, SDVTeamTalent> = {};
        for (const r of rows) {
            if (!wanted.has(String(r.team_id))) continue;
            const composite = ranked('talent_composite', r.talent_composite), ratio = ranked('blue_chip_ratio', r.blue_chip_ratio);
            out[String(r.team_id)] = {
                team_id: r.team_id,
                talent_composite: r.talent_composite, talent_composite_rank: composite.rank, talent_composite_tied: composite.tied,
                blue_chip_ratio: r.blue_chip_ratio, blue_chip_ratio_rank: ratio.rank, blue_chip_ratio_tied: ratio.tied,
            };
        }
        return out;
    } catch (err) {
        console.error(`ERROR while loading cfb team talent ${season}: ${err}`);
        return null;
    }
}

const PREGAME_MODELS_LIMIT = 100; // a team-season is at most 18 weekly snapshots
const PREGAME_MODELS_TIMEOUT_MS = 5_000; // an extra table: a stalled read gives it up instead of holding the page

/** One team-season of a 'pregame-models' table: `[]` without rows; null when the read fails or fills its limit (the API cuts there and still answers `next: null`). */
async function readTeamSeason<T>(table: string, select: string, { season, team_id }: { season: number, team_id: string | number }): Promise<T[] | null> {
    try {
        const content = await requestTable(table, {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), team_id: String(team_id), select, limit: String(PREGAME_MODELS_LIMIT) }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: PREGAME_MODELS_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= PREGAME_MODELS_LIMIT) throw new Error(`no whole team-season in the answer (${content.data.length} rows)`);
        return content.data as T[];
    } catch (err) {
        console.error(`ERROR while loading cfb ${table} (${season} ${team_id}): ${err}`);
        return null;
    }
}

/** cfb.fpi_weekly: every weekly FPI snapshot of one team-season ('pregame-models'). Which one a page may show is utils/pregameModels.ts pickSnapshot's. */
export const retrieveFpiWeekly = (q: { season: number, team_id: string | number }) => readTeamSeason<FpiWeek>('fpi_weekly', FPI_WEEK_COLUMNS.join(','), q);
