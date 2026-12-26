/**
 * Page-side step of the individual player pages (`/players/[id]`, `/nfl/players/[id]`):
 * the league, the id shape, the season query param, and the one redirect the
 * NFL needs.
 *
 * Mirrors `routes/leaderboards.ts` -- the prep is pure-ish and testable, the
 * page file stays three lines, and a malformed id becomes a 404 instead of
 * reaching the Data API as garbage. It also owns the page's Workers Caching
 * policy, as `game.ts` / `matchup.ts` / `charts.ts` own theirs.
 */
import { retrieveSimilarSeasons } from '../resources/cfbSimilarSeasons';
import { shortPosition } from '../utils/compare';
import { scoredIn, scorePosition, type PlayerScoreRead } from '../utils/playerScores';
import { retrievePlayerScore } from '../resources/playerScores';
import { retrieveScheduleAdjustment } from '../resources/cfbPlayerSchedule';
import { SCHEDULE_FIRST_SEASON, type AdjustedLine } from '../utils/cfbPlayerSchedule';
import { SIMILAR_FIRST_SEASON, similarGroup, type SimilarRead } from '../utils/cfbSimilarSeasons';
import { retrieveCfbPlayerCareer } from '../resources/cfbPlayerCareer';
import type { CareerRows } from '../utils/cfbPlayerCareer';
import type { AstroGlobal } from 'astro';
import { readDeadline } from '../utils/readDeadline';
import { CURRENT_YEAR } from '../utils/constants';
import { leaguePath, type League } from '../utils/league';
import { GAME_PERCENTILE_MIN_PLAYS, NO_COHORT, seasonGamePercentileGroup, isEspnAthleteId, isGsisId, PLAYER_NAME_FIELD, type GameLadderCohort, type PlayerCategory, type PlayerGameRow, type SeasonRow } from '../utils/players';
import {
    resolveEspnAthleteId, retrievePlayer, retrievePlayerPage, retrievePlayerSeasons, retrievePlayerGames, retrievePlayerSplits,
    retrieveNflEspnGameIds, retrievePlayerGamePercentiles, retrievePlayerSplitPercentiles, retrieveTeamSummaries, retrieveRankedRows, retrievePlayerPassPlays, retrievePlayerUsage,
    PLAYER_READ_TIMEOUT_MS, type SDVPlayer, type SDVPlayerPage, type SDVPlayerSplit, type SDVTeamSummary,
} from '../resources/sdv';

/**
 * A section read that hasn't settled after PLAYER_READ_TIMEOUT_MS counts as failed, so the
 * page degrades instead of waiting. Several section reads (team summaries, the ladders, the
 * NFL id map, nearby ranks) go through shared helpers that take no signal; this bounds them
 * all at the one place the page waits on them, without changing those helpers' other callers.
 */
export function withDeadline<T>(read: Promise<T>, ms = PLAYER_READ_TIMEOUT_MS): Promise<T> {
    return readDeadline(read, ms, () => new Error(`player section read timed out after ${ms}ms`));
}
import { isFeatureEnabled } from '../utils/features';
import { neighborSelfRow, PLAYER_NEIGHBOR_METRICS, playerKey, playerNeighborLists, type NeighborList } from '../utils/neighbors';
import { passDirectionFirstSeason, type PassPlay } from '../utils/passDirection';
import { retrieveCfbPlayerWar, retrieveNflPlayerWar, type CfbPlayerWarRow, type NflPlayerWarRow } from '../resources/playerWar';
import { USAGE_FIRST_SEASON, type UsageRow } from '../utils/usageBoard';

/** Every section's data, each the empty shape when its read failed. */
export interface PlayerSections {
    seasonRows: SeasonRow[];
    games: PlayerGameRow[];
    splits: SDVPlayerSplit[];
    /** nflverse game id -> ESPN event id (NFL only) */
    espnGameIds: Record<string, string>;
    /** the league-season distribution the game log's second shading reads */
    leagueBreaks: Record<string, number[]>;
    /** the population those breakpoints are over: a position group (or null for every
     *  player) and a play floor (0 for none) -- whichever the API had a ladder for */
    leagueCohort: GameLadderCohort;
    /** split -> metric -> the league-season distribution the splits table shades against */
    splitBreaks: Record<string, Record<string, number[]>>;
    /** split -> the position group its breakpoints are over, or null for every player */
    splitCohorts: Record<string, string | null>;
    /** the season's team_summaries rows, for the Team Context panel */
    teamRows: SDVTeamSummary[];
    /** nearby-rank lists ('rank-neighbors'), one per metric of his ranked category this season */
    neighborLists: NeighborList[];
    /** his pass attempts this season ('player-pass-direction'); null = no read (flag off, no passing row, an early
     *  season) or a failed one, and either way no panel */
    passPlays: PassPlay[] | null;
    /** his WAR row(s) this season ('nfl-player-war', 'cfb-player-war'): undefined = no read (the league's flag off, the
     *  career view) and no block; null = a failed read; [] = no row */
    war?: NflPlayerWarRow[] | CfbPlayerWarRow[] | null;
    /** his usage_players rows this season, one per team ('player-profile-tiles'); [] with the flag off, before
     *  USAGE_FIRST_SEASON, in the career view, or on a failed read (`failed.usage`) */
    usage: UsageRow[];
    /** the career view's Role by Season rows ('cfb-player-careers'): undefined = no read (flag off, NFL, or a season view), null = a failed read */
    career?: CareerRows | null;
    /** the season view's Similar Seasons ('cfb-similar-seasons'): undefined = no read (flag off, NFL, the career view, or a position the pool
     *  does not cover), null = a failed read */
    similar?: SimilarRead | null;
    /** the season view's Player Score ('cfb-player-scores'): undefined = no read or no score that season; null = the read failed */
    score?: PlayerScoreRead | null;
    /** the season view's Adjusted for Schedule ('cfb-player-schedule-adjustment'): undefined = no read or too few plays; null = the read failed */
    schedule?: AdjustedLine[] | null;
    /** which panels have to say "unavailable" instead of "nothing to show" */
    failed: { seasons: boolean; games: boolean; splits: boolean; neighbors: boolean; usage: boolean };
}

interface PlayerParams {
    player: SDVPlayer;
    /**
     * The season to show, always one the player actually has rows for, or
     * `null` when `?season=` is absent -- which is the CAREER view, the page's
     * default (review on #267).
     */
    season: number | null;
    sections: PlayerSections;
}

/**
 * `unavailable` is NOT `notFound`: a crosswalk or identity read that FAILED is
 * an outage, and answering it with a 404 would tell a crawler the player does
 * not exist and hide the outage from anything watching status codes. It becomes
 * a 503 with `no-store`.
 */
export type PlayerPrep =
    { redirect: string } | { notFound: true } | { unavailable: true } | PlayerParams;

/**
 * A rendered player page is cacheable per (league, id, season) -- all three are
 * in the URL, which is the Workers Caching key: the league and the id in the
 * path, the season in `?season=`. Tagged so `/admin/api/purge-game?tags=player`
 * can clear every one after a producer republish.
 */
export const PLAYER_CACHE = { maxAge: 60 * 60, swr: 60 * 60 * 6, tags: ['player'] };
/**
 * A finished season and the career view: what they show moves only with a Data API ingest, whose purge clears the
 * 'player' tag (utils/pagePurge.ts), so they keep the team pages' three days (astro.config.mjs) as the backstop.
 * Changed markup or a flipped flag reaches a kept copy in that time, or at once with `purge-game-cache` `tags=player`.
 */
export const SETTLED_PLAYER_CACHE = { ...PLAYER_CACHE, maxAge: 60 * 60 * 24 * 3 };
/** The current season's page asks ESPN for the game being played (`livePlayerGames`), which no purge follows. */
export const playerCache = (season: number | null) => (season === null || season < CURRENT_YEAR ? SETTLED_PLAYER_CACHE : PLAYER_CACHE);

/**
 * Hand the policy to Workers Caching. Optional-chained and wrapped the way
 * `middleware.ts` does it: the cache provider is a Cloudflare runtime thing and
 * is absent in dev and under the Container API.
 */
export function setCache(Astro: AstroGlobal, config: typeof PLAYER_CACHE | false): void {
    try { Astro.cache?.set(config); } catch { /* cache provider absent in dev */ }
}

/**
 * Never cache this response. `Astro.cache.set(false)` emits NO header, and
 * Workers Caching holds a header-less 200 for a heuristic ~2 hours -- so a 404
 * from one bad upstream minute would freeze a real player's page as a 404 with
 * no way to purge it. Opting out has to be explicit, exactly as `game.ts` says.
 */
export function uncacheable(Astro: AstroGlobal): void {
    setCache(Astro, false);
    try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
}

/**
 * The answer to an identity/crosswalk read that failed: a 503 that monitoring
 * can see, never a 404 that says the player does not exist.
 */
export const PLAYER_UNAVAILABLE = (): Response => new Response(
    'Player data is temporarily unavailable. Please try again shortly.',
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } },
);

export async function preparePlayer(Astro: AstroGlobal, league: League): Promise<PlayerPrep> {
    Astro.locals.league = league;
    const id = Astro.params.id;
    if (!id) {
        uncacheable(Astro);
        return { notFound: true };
    }

    const seasonParam = Astro.url.searchParams.get('season');
    const valid = seasonParam !== null && /^\d{4}$/.test(seasonParam);
    const season = valid ? parseInt(seasonParam as string) : null;
    // carry the VALIDATED TEXT through the redirect, not the parsed number:
    // `?season=0000` parses to 0, which is falsy and would drop the param, and
    // `?season=0202` would be rewritten to `202`. Either way the canonical URL
    // would render the latest season instead of the 404 those ask for.
    const query = valid ? `?season=${seasonParam}` : '';

    // The NFL season leaderboards key on gsis, so their rows can only link here
    // with a gsis id. Resolve it through the nflverse crosswalk ONCE and send the
    // reader to the canonical ESPN-id URL -- the id every other surface uses, and
    // the only one the Data API's player routes accept.
    if (league === 'nfl' && isGsisId(id)) {
        // A gsis id nobody has is a 404; a crosswalk read that FAILED is an
        // outage and says so. Either way the answer is not cached -- a 302 or a
        // 404 frozen on a transient miss would outlive the miss.
        let espnId: string | null;
        try {
            espnId = await resolveEspnAthleteId(id);
        } catch (e) {
            console.error(`ERROR while resolving gsis ${id}: ${e instanceof Error ? e.stack : String(e)}`);
            uncacheable(Astro);
            return { unavailable: true };
        }
        uncacheable(Astro);
        if (!espnId) return { notFound: true };
        return { redirect: leaguePath(league, `/players/${espnId}`) + query };
    }

    if (!isEspnAthleteId(id)) {
        uncacheable(Astro);
        return { notFound: true };
    }

    // The one fetch the ROUTE makes, and the only one on the page that cannot
    // degrade: the Data API 404s an id with no rows anywhere, and that 404 has
    // to become the site's 404 -- an identity shell for a player who does not
    // exist would be indexed as a thin page. A read that THROWS is a different
    // thing and answers differently (503, see `PlayerPrep`); either way it is
    // uncacheable, so neither can freeze a real player's page.
    // The one-call read brings the sections' rows with the identity; when it could not
    // answer (`undefined`), the identity and the sections are read on their own.
    const page = await retrievePlayerPage(id, league, season);
    let player: SDVPlayer | null = null;
    try {
        player = page === undefined ? await retrievePlayer(id, league) : page?.player ?? null;
    } catch (e) {
        console.error(`ERROR while loading player ${id}: ${e instanceof Error ? e.stack : String(e)}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    if (!player) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a hand-typed season the player has no rows for is a 404 too; the dropdown
    // only ever offers seasons from `player.seasons`
    if (season !== null && !player.seasons.includes(season)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // no `?season=` is not "the latest season": it is the career view
    const { sections, degraded } = await loadPlayerSections(player, season, league, Astro.locals, page ?? undefined);
    // A page rendered around a failed read is served, but never cached: frozen
    // for the TTL it would keep saying "unavailable" long after the upstream
    // recovered (CodeRabbit on #267). The reads are made HERE, not in the page
    // component, because the page streams -- by the time a component's reads
    // settle, the response headers are already gone.
    if (degraded) uncacheable(Astro);
    // the separate reads' stored copies carry no ingest stamp, so rows from before a purge must not stay for days
    else setCache(Astro, page === undefined ? PLAYER_CACHE : playerCache(season));
    return { player, season, sections };
}

const TEAM_CONTEXT_METRICS = ['EPAplay_off', 'success_off', 'explosive_off', 'EPAplay_def'];

/**
 * The game log's league ladder, narrowest first: his position group's games of
 * GAME_PERCENTILE_MIN_PLAYS+ plays, then every player's at the same floor, then every
 * player-game. The API 404s (`{}`) a cohort under its 30-game minimum -- a TE group in
 * week 1 -- and that 404 used to leave the page with no league ladder at all. A read
 * that FAILS still throws, so the section is marked degraded rather than quietly widened.
 */
export async function loadGameLadder(season: number, league: League, group: string | null):
    Promise<{ breaks: Record<string, number[]>, cohort: GameLadderCohort }> {
    const steps: GameLadderCohort[] = [
        ...(group ? [{ group, minPlays: GAME_PERCENTILE_MIN_PLAYS }] : []),
        { group: null, minPlays: GAME_PERCENTILE_MIN_PLAYS },
        NO_COHORT,
    ];
    // all steps at once (an empty cohort's 404 is cached only half an hour, so serial reads can cost a round trip each),
    // read back in order exactly as the serial chain would: the first non-empty wins, an
    // empty one moves on, and a throw counts only if no earlier step had answered
    const reads = await Promise.allSettled(steps.map((c) => retrievePlayerGamePercentiles(season, league, c.group, c.minPlays)));
    for (const [i, r] of reads.entries()) {
        if (r.status === 'rejected') throw r.reason;
        if (Object.keys(r.value).length > 0) return { breaks: r.value, cohort: steps[i] };
    }
    return { breaks: {}, cohort: NO_COHORT };
}

/**
 * The splits table's distributions, resolved PER SPLIT: his position group's
 * player-seasons where the group response has that split, every player's otherwise.
 * The route leaves out a split whose group cohort is under 30 player-seasons (red zone
 * for a TE group) and 404s (`{}`) when none qualifies, so a split widens on its own
 * rather than the whole table. Both read at once; a read that FAILS throws, so the
 * section is marked degraded rather than quietly widened. No group (OL, defense) is
 * the all-players read alone.
 */
export async function loadSplitBreaks(season: number, league: League, group: string | null):
    Promise<{ breaks: Record<string, Record<string, number[]>>, cohorts: Record<string, string | null> }> {
    const [all, byGroup] = await Promise.all([
        retrievePlayerSplitPercentiles(season, league),
        group ? retrievePlayerSplitPercentiles(season, league, group) : Promise.resolve({}),
    ]);
    const breaks: Record<string, Record<string, number[]>> = {};
    const cohorts: Record<string, string | null> = {};
    for (const split of new Set([...Object.keys(all), ...Object.keys(byGroup)])) {
        const mine = (byGroup as Record<string, Record<string, number[]>>)[split];
        breaks[split] = mine ?? all[split];
        cohorts[split] = mine ? group : null;
    }
    return { breaks, cohorts };
}

/**
 * Every section's read, settled independently: `Promise.all` would let one
 * upstream hiccup reject the lot and blank a page whose other sections were
 * fine. The career view needs only the season rows; the season-only reads are
 * not made at all rather than made and thrown away. `page` is the one-call read's
 * answer: its season, game and split rows are used instead of reading them again.
 */
export async function loadPlayerSections(player: SDVPlayer, season: number | null, league: League,
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean> } = {}, page?: SDVPlayerPage):
    Promise<{ sections: PlayerSections, degraded: boolean }> {
    const seasons: Promise<SeasonRow[]> = page ? Promise.resolve(page.seasons) : retrievePlayerSeasons(player.espn_id, league);
    // College roster identities use both the display name ("Quarterback")
    // and the abbreviation. Leave the original header and roster intact.
    const short = shortPosition(player.position);
    const position = typeof short === 'string' ? short.trim().toUpperCase() : null;
    const scoreAt = scorePosition(position);
    const group = similarGroup(position);
    const log: Promise<PlayerGameRow[]> = season === null ? Promise.resolve([]) : page ? Promise.resolve(page.games) : retrievePlayerGames(player.espn_id, season, league);
    const reads = await Promise.allSettled([
        withDeadline(seasons),
        withDeadline(log),
        withDeadline(season === null ? Promise.resolve([]) : page ? Promise.resolve(page.splits) : retrievePlayerSplits(player.espn_id, season, league)),
        withDeadline(season !== null && league === 'nfl' ? retrieveNflEspnGameIds(season) : Promise.resolve({})),
        // a not-yet-deployed percentiles route is a 404 -> {}, not a failure
        // the ladder's cohort is that season's roster group, so it waits on the seasons read
        // (a failed one falls back to the identity's position; the section marks itself failed)
        withDeadline(season === null ? Promise.resolve(null) : seasons.catch((): SeasonRow[] => [])
            .then((rows) => loadGameLadder(season, league, seasonGamePercentileGroup(rows, season, player.position)))),
        // one cached call for the whole season, filtered to his team(s) by the page; strict, so a failed one is not kept
        withDeadline(season === null ? Promise.resolve([]) : retrieveTeamSummaries({ season, league, columns: TEAM_CONTEXT_METRICS, strict: true })),
        // the splits table's cohort is the same roster group, so it waits on the seasons read too
        withDeadline(season === null ? Promise.resolve(null) : seasons.catch((): SeasonRow[] => [])
            .then((rows) => loadSplitBreaks(season, league, seasonGamePercentileGroup(rows, season, player.position)))),
        // 'player-pass-direction': only a season he has a passing row in, from the first season ESPN's text charts
        withDeadline(season === null || !isFeatureEnabled('player-pass-direction', locals) || season < passDirectionFirstSeason(league) ? Promise.resolve(null)
            : seasons.catch((): SeasonRow[] => [])
                .then(async (rows) => {
                    if (!rows.some((r) => r.category === 'passing' && Number(r.season) === season)) return null;
                    // a failed read rejects, so the page is degraded and not cached without the panel (as the team page's dontCache)
                    const plays = await retrievePlayerPassPlays(season, player.espn_id, league);
                    if (plays === null) throw new Error('the pass-plays read failed');
                    return plays;
                })),
        // 'nfl-player-war' / 'cfb-player-war': his season row by his gsis id or, in college, his ESPN id; a failed read
        // rejects, so the page is degraded (not cached)
        withDeadline<PlayerSections['war']>(season === null || !(league === 'nfl' || league === 'cfb') || !isFeatureEnabled(`${league}-player-war`, locals) ? Promise.resolve(undefined)
            : league === 'nfl' ? retrieveNflPlayerWar(season, player.gsis_id) : retrieveCfbPlayerWar(season, player.espn_id)),
        // 'player-profile-tiles': his usage_players rows (target and share-of-team), from the table's first sound season
        withDeadline(season === null || !isFeatureEnabled('player-profile-tiles', locals) || season < USAGE_FIRST_SEASON ? Promise.resolve([])
            : retrievePlayerUsage(player.espn_id, season, league)),
        withDeadline<PlayerSections['career']>(season !== null || league !== 'cfb' || !isFeatureEnabled('cfb-player-careers', locals) ? Promise.resolve(undefined)
            : retrieveCfbPlayerCareer(player.espn_id)),
        withDeadline<PlayerSections['similar']>(season === null || league !== 'cfb' || season < SIMILAR_FIRST_SEASON || !group || !isFeatureEnabled('cfb-similar-seasons', locals) ? Promise.resolve(undefined)
            : retrieveSimilarSeasons(group, String(player.espn_id), season)),
        withDeadline<PlayerSections['score']>(season === null || league !== 'cfb' || !scoreAt || !scoredIn(scoreAt, season) || !isFeatureEnabled('cfb-player-scores', locals) ? Promise.resolve(undefined)
            : retrievePlayerScore(scoreAt, String(player.espn_id), season)),
        // 'cfb-player-schedule-adjustment': by his name and school in the season rows, and the opponents in his game log
        withDeadline<PlayerSections['schedule']>(season === null || league !== 'cfb' || season < SCHEDULE_FIRST_SEASON || !isFeatureEnabled('cfb-player-schedule-adjustment', locals) ? Promise.resolve(undefined)
            : Promise.all([seasons, log]).then(([rows, games]) => retrieveScheduleAdjustment(rows, games, season))),
    ]);
    const [history, games, splits, ids, percentiles, teams, splitStats, passing, war, usage, career, similar, score, schedule] = reads;
    function value<T, F>(r: PromiseSettledResult<T>, empty: F): T | F {
        if (r.status === 'fulfilled') return r.value;
        console.error(`player page: a section read failed: ${r.reason}`);
        return empty;
    }
    // Nearby ranks ('rank-neighbors'): one category read, the one neighborSelfRow
    // picks (his busiest ranked category this season); no ranked row, no lists.
    const seasonRows = value(history, []);
    let neighborLists: NeighborList[] = [];
    let neighborsFailed = false;
    const own = season === null || !isFeatureEnabled('rank-neighbors', locals) ? undefined
        : neighborSelfRow(seasonRows, season);
    if (own && season !== null) {
        const category = own.category as PlayerCategory;
        try {
            const rows = await withDeadline(retrieveRankedRows({ table: category, season, metrics: PLAYER_NEIGHBOR_METRICS[category],
                idColumns: ['player_id', PLAYER_NAME_FIELD[category], 'team_id', 'pos_team'], league }));
            neighborLists = playerNeighborLists(rows, playerKey(own), category, { ...locals, league }, season);
        } catch (e) {
            console.error(`player page: the nearby-ranks read failed: ${e}`);
            neighborsFailed = true;
        }
    }
    const ladder = value(percentiles, null);
    const splitLadder = value(splitStats, null);
    return {
        sections: {
            seasonRows, games: value(games, []), splits: value(splits, []),
            espnGameIds: value(ids, {}), leagueBreaks: ladder?.breaks ?? {},
            leagueCohort: ladder?.cohort ?? NO_COHORT, teamRows: value(teams, []),
            splitBreaks: splitLadder?.breaks ?? {}, splitCohorts: splitLadder?.cohorts ?? {},
            neighborLists, passPlays: value(passing, null), usage: value(usage, []),
            // spread only when read, so the flag-off sections are the same object as before
            ...(war.status === 'fulfilled' && war.value === undefined ? {} : { war: value(war, null) }),
            ...(career.status === 'fulfilled' && career.value === undefined ? {} : { career: value(career, null) }),
            ...(similar.status === 'fulfilled' && similar.value === undefined ? {} : { similar: value(similar, null) }),
            ...(score.status === 'fulfilled' && !score.value ? {} : { score: value(score, null) }),
            ...(schedule.status === 'fulfilled' && !schedule.value ? {} : { schedule: value(schedule, null) }),
            failed: {
                seasons: history.status === 'rejected', games: games.status === 'rejected',
                splits: splits.status === 'rejected', neighbors: neighborsFailed,
                usage: usage.status === 'rejected',
            },
        },
        degraded: reads.some((r) => r.status === 'rejected') || neighborsFailed,
    };
}
