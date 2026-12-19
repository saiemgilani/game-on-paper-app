import { URLSearchParams } from 'node:url';
import type { ESPNGameHeader } from '../espn';
import { CURRENT_YEAR, MIN_PERCENTILE_WEEK, SDV_TEAM_METRIC_CATEGORIES, TEAM_SEASON_PCTILES } from '../../utils/constants';
import { LEAGUES, leagueSource, type League } from '../../utils/league';
import { readTable, requestTable, sdvIngestStamp, sdvPin, type SdvPin } from './transport';
import type { Row } from './response';

export interface SDVSeasonPercentile {
    season: number
    pctile: number
    GEI: number
    EPAplay: number
    pass_success: number
    rush_success: number
    early_down_success: number
    early_down_EPA: number
    late_down_success: number
    success: number
    yardsplay: number
    dropbacks: number
    rushes: number
    EPAdropback: number
    EPArush: number
    yardsdropback: number
    pass_explosive: number
    rush_explosive: number
    explosive: number
    third_down_success: number
    red_zone_success: number
    play_stuffed: number
    nonExplosiveEpaPerPlay: number
    havoc: number
    yardsrush: number
    lineyards: number
    opportunity_run: number
    third_down_distance: number
    /** cfbfastR-cfb-data #178 on; absent from older ladders and NFL's */
    run_stopped?: number | null
    power_success?: number | null
}

/**
 * The season whose percentile ladder a game is ranked against: its own, except
 * early in a season that is still being played. That season's ladder is built
 * from the games played so far, so before week `MIN_PERCENTILE_WEEK` it rests on
 * a few weeks of games and its tails move week to week; those games (and
 * preseason ones) rank against the previous season's full ladder, and the box
 * caption names that season. A finished season is always its own: its ladder
 * is complete, and the eras differ (havoc's pass-breakup coverage, EPA levels).
 *
 * The rule goes by week because the ladder carries no sample size: the
 * endpoint answers 99 rows, one per `pctile`, and nothing about how many
 * team-games built them. A count from the data side would make it exact.
 * "Still being played" is ESPN's `season.current`; a header without it falls
 * back to `CURRENT_YEAR`.
 */
export function percentileSeason(header: Pick<ESPNGameHeader, 'season' | 'week'>): number {
    const { year, type, current } = header.season;
    if (!(current ?? year >= CURRENT_YEAR)) return year;
    const early = type == 1 || (type == 2 && header.week < MIN_PERCENTILE_WEEK);
    return early ? year - 1 : year;
}

const LADDER_POINTS = Array.from({ length: 99 }, (_, i) => (i + 1) / 100);

// The game page uses GEI and EPA/play. Optional metrics vary by league and vintage.
function matchesLadder(rows: readonly Row[], year?: number, percentile?: number): boolean {
    if (!rows.length) return true;
    if (!rows.every(row => Number.isInteger(row.season) && (year == null || row.season === year)
        && Number.isFinite(row.GEI) && Number.isFinite(row.EPAplay))) return false;

    // Trends request one point per season. A game needs all 99 points exactly once, in any order.
    if (percentile != null) {
        return percentile >= 0 && percentile <= 1 && rows.every(row => row.pctile === percentile)
            && new Set(rows.map(row => row.season)).size === rows.length;
    }
    const points = new Set(rows.map(row => row.pctile));
    return rows.length === LADDER_POINTS.length && LADDER_POINTS.every(point => points.has(point));
}

export async function retrievePercentiles(season?: number, percentile?: number, maxLookback = 2004, league: League = 'cfb', pin?: SdvPin): Promise<SDVSeasonPercentile[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (season == null && percentile == null) return [];
    if (season != null && (!Number.isInteger(season) || !Number.isFinite(maxLookback))) return [];
    const source = leagueSource(league);
    const query = new URLSearchParams();
    if (season != null) query.set('season', String(season));
    if (percentile != null) query.set('pctile', String(percentile));

    // A successful empty read is the only evidence that the season has no ladder.
    // A percentile-only query spans seasons and must never walk backwards.
    for (let year = season; ; ) {
        const result = await readTable<SDVSeasonPercentile>('percentiles', {
            source, query, cacheTTL: 7 * 86_400, pin,
            // These unpaginated queries must be complete, even when the data array is empty.
            checkTable: ({ data, count, next }) => next == null && (count === undefined || count === data.length)
                && matchesLadder(data, year, percentile),
        });
        if (result.kind === 'rows') return result.body.data;
        if (result.kind !== 'empty') {
            console.error(`could not load percentiles for ${league} in ${year}: ${result.error}`);
            return [];
        }
        if (year == null || year - 1 < maxLookback) return [];
        year -= 1;
        query.set('season', String(year));
    }
}

/** The team-SEASON distribution of one metric in one season ('team-season-bands'): `values` are its
 *  TEAM_SEASON_PCTILES quantiles over every team's season. `metric` is the team_summaries column name, so it needs
 *  no key translation. One row per (season, metric) rather than one per point keeps the island's props under
 *  today's team-game ladder (~600 rows for cfb instead of ~3,000). */
export interface SDVTeamSeasonBand {
    season: number
    metric: string
    values: number[]
}

// the trend chart's dropdown metrics -- the 26 the route serves
const TEAM_SEASON_METRICS = new Set(['differential', 'offensive', 'defensive'].flatMap(c => Object.keys(SDV_TEAM_METRIC_CATEGORIES[c])));

/** The route's rows -> their five ladder points, dropping any row whose shape is off (a metric the chart does not
 *  know, or breaks that are not 101 finite, non-decreasing numbers). */
export function teamSeasonBands(rows: unknown): SDVTeamSeasonBand[] {
    if (!Array.isArray(rows)) return [];
    const out: SDVTeamSeasonBand[] = [];
    let dropped = 0;
    for (const row of rows) {
        const breaks = row?.breaks;
        const ok = Number.isInteger(row?.season) && TEAM_SEASON_METRICS.has(row?.metric) && Array.isArray(breaks) && breaks.length === 101
            && breaks.every((b: unknown, i: number) => typeof b === 'number' && Number.isFinite(b) && (i === 0 || b >= breaks[i - 1]));
        if (!ok) { dropped++; continue; }
        // 4 decimals is far below a pixel on any of these axes, and halves the bytes
        out.push({ season: row.season, metric: row.metric, values: TEAM_SEASON_PCTILES.map(p => Math.round(breaks[Math.round(p * 100)] * 1e4) / 1e4) });
    }
    if (dropped) console.warn(`team season percentiles: dropped ${dropped} malformed row(s)`);
    return out;
}

/**
 * The team-season distribution of every trend-chart metric, every season (sdv-db `team_summaries/percentiles`),
 * flattened to the five ladder points so only those reach the client. One read per league (~1.2 MB cfb), keyed by
 * team_summaries' ingest stamp so it moves when that table re-ingests. A 404 (no season with enough teams), a
 * failed read or a throw (no token, KV down) is no bands: `[]`.
 */
export async function retrieveTeamSeasonPercentiles(league: League = 'cfb', pin?: SdvPin): Promise<SDVTeamSeasonBand[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    try {
        // a caller showing the stamp passes its own pin (National Trends); `table`: the sub-route moves with team_summaries
        if (!pin) pin = sdvPin(await sdvIngestStamp(league, 'team_summaries'));
        if (pin) pin.table = 'team_summaries';
        const content = await requestTable('team_summaries/percentiles', { source: leagueSource(league), cacheTTL: 60 * 60 * 24 * 7, pin });
        return teamSeasonBands(content.data);
    } catch (err) {
        console.error(`could not load team season percentiles for ${league}: ${err}`);
        return [];
    }
}
