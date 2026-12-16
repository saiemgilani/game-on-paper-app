/**
 * 'pregame-models' (S18): ESPN's FPI and the preseason projected wins beside the college matchup view, on the pregame page
 * and in the Matchup Builder. Pure: the reads are resources/sdv.ts, the page step routes/pregameModels.ts.
 */

export const PREGAME_MODELS_FLAG = 'pregame-models';

/** One row of cfb.fpi_weekly: one team's FPI in one of ESPN's weekly snapshots, as the table carries it. */
export interface FpiWeek {
    /** 2 regular season, 3 postseason, whose weeks start again at 1 */
    season_type: number
    week: number
    fpi: number | null
    /** among FBS teams; the table's `fpirank` is stale on some rows (a constant 50 for Notre Dame through 2020), this one never */
    rank: number | null
    /** when ESPN last computed the row */
    last_updated: string | null
    /** ESPN's run key, YYYYMMDDhh in Eastern time and four more digits: the games the rating has seen run up to here. The four
     *  are 0000 through 2025; in 2026 some are no clock time (0068), so they say only that the run is past the hour */
    run_date_time_key: number | null
    /** computed after a later week's snapshot: nearly always the week-1 slot, which ESPN overwrites in December */
    snapshot_out_of_sequence: boolean | null
    /** false: computed in one pass years later, so `last_updated` is not the season's */
    snapshot_is_contemporaneous: boolean | null
}
export const FPI_WEEK_COLUMNS = ['season_type', 'week', 'fpi', 'rank', 'last_updated', 'run_date_time_key', 'snapshot_out_of_sequence', 'snapshot_is_contemporaneous'] as const;

/** The game a pregame page is for: only a snapshot from before it may be shown. */
export interface GameMoment { kickoff: string, seasonType: number, week: number }

/** One team's FPI as the page shows it. */
export interface FpiRating { value: number, rank: number | null, date: string }
/** Null for a team with no snapshot: an FCS team, or none from before the game. */
export interface FpiRatings { home: FpiRating | null, away: FpiRating | null }
/** Null for a team-season with no projection. */
export interface ProjectedWins { home: number | null, away: number | null }
/**
 * What the matchup view gets: two halves that stand alone. `fpi` is ESPN's and free; `wins` is ours and a Plus number, so
 * a reader without Plus has 'locked' in its place. Null: nothing to show. `failed`: a read failed, so the page is held briefly.
 */
export interface PregameModels { seasons: { home: string, away: string }, fpi: FpiRatings | 'failed' | null, wins: ProjectedWins | 'locked' | null, failed: boolean }

/** The run key as an instant that is never before the run: its hour, or the next one when the last four digits are not 0000.
 *  Read as UTC-5 all year, so in daylight time it is an hour later still. */
function runTime(key: number | null): number {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{4})$/.exec(String(key ?? ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 5 + (m[5] === '0000' ? 0 : 1)) : NaN;
}

/**
 * When everything a snapshot has seen had happened: the later of its two stamps. Neither is enough alone. Through 2022
 * `last_updated` can be weeks older than the games in the rating (2022 week 7 says October 4 and counts week 7's games);
 * in 2026 the run key can be (week 9 says September 26). NaN when either is missing, which no comparison passes.
 */
export const snapshotTime = (r: FpiWeek): number => Math.max(Date.parse(r.last_updated ?? ''), runTime(r.run_date_time_key));

const weekOrder = (seasonType: number, week: number) => seasonType * 100 + week;

/**
 * The snapshot to show for a team-season, or null.
 * With a game: the newest one from before its kickoff and no later than its week, never an out-of-sequence row. The week alone
 * is no guard: through 2025 the week's snapshot was taken after that week's games.
 * Without one (the Matchup Builder, which compares whole seasons): the season's newest, the final rating once it is over.
 */
export function pickSnapshot(rows: FpiWeek[], game?: GameMoment): FpiWeek | null {
    const kickoff = game ? Date.parse(game.kickoff) : Infinity;
    let best: FpiWeek | null = null;
    for (const r of rows) {
        const t = snapshotTime(r);
        if (typeof r.fpi !== 'number' || !(t < kickoff)) continue;
        if (game && (r.snapshot_out_of_sequence !== false || !(weekOrder(r.season_type, r.week) <= weekOrder(game.seasonType, game.week)))) continue;
        const newer = best === null || t > snapshotTime(best)
            || (t === snapshotTime(best) && weekOrder(r.season_type, r.week) > weekOrder(best.season_type, best.week));
        if (newer) best = r;
    }
    return best;
}

/** The day a snapshot describes, "Dec 7, 2026": the run's day for a row ESPN computed years later, else its stamp's. */
export function snapshotDate(r: FpiWeek): string {
    const t = r.snapshot_is_contemporaneous === false ? runTime(r.run_date_time_key) : snapshotTime(r);
    return new Date(t).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
}

export function fpiRating(weeks: FpiWeek[], game?: GameMoment): FpiRating | null {
    const s = pickSnapshot(weeks, game);
    return s && { value: s.fpi!, rank: s.rank, date: snapshotDate(s) };
}
