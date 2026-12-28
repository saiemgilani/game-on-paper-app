/**
 * Page-side step of the season team page (`/year/[year]/team/[id]`): parameter
 * checks, the ESPN + season-table reads, and the not-found decision. The
 * template lives in `components/routes/SeasonTeamRoute.astro`.
 */
import type { AstroGlobal } from 'astro';
import { retrieveTeamInformation, type ESPNTeam } from '../resources/espn';
import {
    SummaryType, resolveEspnAthleteId, retrievePlayerSummaries,retrieveSeasonOpponentSplits, retrieveTeamAdjustedBreakdowns, retrieveTeamAdjustmentLedger, retrieveTeamOpponentSplits, retrieveTeamPassPlays, retrieveTeamPlayTendencies, retrieveTeamSummaries, retrieveTeamSeasonInformation, retrieveTeamSpecialTeamsPhase, retrieveTeamRatingRow, retrieveTeamRatingsWeekly, retrieveTeamSeasonUsage, retrieveTeamTendencies, teamSummaryColumns,
    type SDVPassingSummary, type SDVReceivingSummary, type SDVRushingSummary, type SDVTeamSeasonInformation, type SDVTeamSummary, type SDVTeamTendency,
} from '../resources/sdv';
import { isFeatureEnabled } from '../utils/features';
import { fiveFactorColumns, turnoverLuckGated } from '../utils/fiveFactors';
import { gameSetOf, gameSetTable, seasonTeams, type GameSetTable, type GameSplits } from '../utils/gameSet';
import type { League } from '../utils/league';
import { retrieveSimilarTeams } from '../resources/teamSimilarSeasons';
import { SDVRequestError } from '../resources/sdv/response';
import { SIMILAR_TEAMS_FIRST_SEASON, type SimilarTeamsRead } from '../utils/teamSimilarSeasons';
import { TEAM_NEIGHBOR_METRICS, teamNeighborLists, type NeighborList } from '../utils/neighbors';
import { rankTies, tiesOfRow, type RankTies } from '../utils/misc';
import { teamSplitColumns } from '../utils/teamSplits';
import { LEADER_HEADSHOT_FIRST_SEASON, leaderEspnIds, topByPlays } from '../utils/players';
import type { LedgerRow } from '../utils/scheduleEffect';
import { passDirectionFirstSeason, type TeamPassPlays } from '../utils/passDirection';
import { PLAY_TENDENCIES_FIRST_SEASON, playTendencyTable, type PlayTendencyTable } from '../utils/playTendencies';
import { breakdownsFirstSeason, type BreakdownRow } from '../utils/adjustedBreakdowns';
import { specialTeamsFirstSeason, type SpecialTeamsRow } from '../utils/specialTeamsPhase';
import type { RatingWeek } from '../utils/ratingTrajectory';
import type { TeamRatingRow, TeamRatingWeek } from '../utils/ratingsShelf';
import { seasonTargetTree, type SeasonTargetTree } from '../utils/seasonTargetTree';
import { SEASON_TARGET_EPA, targetEpaEnabled } from '../utils/targetEpaShade';
import { PROJ_RETRY_TTL_S, projectedSchedule, projectionTtl, ratingsByTeam, scoringAverages, type ProjectedSchedule } from '../utils/projectedSchedule';

export interface SeasonTeamData {
    league: League;
    year: string;
    id: string;
    team: ESPNTeam;
    teamSeason: SDVTeamSeasonInformation | null;
    teamSummaries: SDVTeamSummary[];
    passers: SDVPassingSummary[];
    rushers: SDVRushingSummary[];
    receivers: SDVReceivingSummary[];
    /** NFL only: each leader's gsis id -> ESPN athlete id (null when the crosswalk has none); {} for college */
    leaderEspnIds: Record<string, string | null>;
    neighborLists: NeighborList[];
    /**
     * The rank ties (formatRank's `ties`) of `teamSummaries[0]`, by `_rank` column, from the every-team read the nearby-rank
     * lists make (none without it). The two reads are cached apart, so
     * only the columns whose value and rank are the same in both: one refreshed before the other says nothing of its ties.
     */
    summaryTies?: RankTies;
    /** 'vs-opponent' only: null with the flag off (no read) or when either read failed */
    opponentSplits: GameSplits | null;
    /** the team's team_tendencies row; read only with 'team-splits' on */
    teamTendency?: SDVTeamTendency;
    /** every team's row for the season, the splits' rank population (same read) */
    seasonTendencies?: SDVTeamTendency[];
    /** 'game-set-filter' only: the Team Stats panel for `?games=`; null with the flag off (no read, `?games=` unread) or when the season read failed */
    gameSet: GameSetTable | null;
    /** 'cfb-schedule-effect' / 'nfl-schedule-effect' only: the team-season's ledger rows; null with the flag off (no read) or when the read failed */
    ledger?: LedgerRow[] | null;
    /** 'team-pass-direction' (NFL: 'nfl-pass-direction') only: the team-season's pass attempts, its own and its opponents'; null with the flag off (no read) or when either read failed */
    passPlays?: TeamPassPlays | null;
    /** 'nfl-team-tendencies' only (NFL): the Play Tendencies rows; null with the flag off (no read), before 2006, before the team's first game or when the play reads failed */
    playTendencies?: PlayTendencyTable | null;
    /** 'cfb-adjusted-breakdowns' (NFL: 'nfl-team-breakdowns') only: the team-season's breakdowns row ([] when the season does not rate the team); null with the flag off (no read), before the league's first season or when the read failed */
    breakdowns?: BreakdownRow[] | null;
    /** 'cfb-special-teams-phase' (NFL: 'nfl-special-teams-phase') only: the team-season's special-teams row ([] when the season does not rate the team); null with the flag off (no read), before the league's first season or when the read failed */
    specialTeams?: SpecialTeamsRow[] | null;
    /** 'cfb-rating-trajectory' (NFL: 'nfl-rating-trajectory') only: the team-season's ratings_weekly rows ([] when the season has none for the team); null with the flag off (no read) or when the read failed */
    ratingWeeks?: RatingWeek[] | null;
    /** 'cfb-ratings-shelf' only: the team's row of the season's ratings; undefined with the flag off (no read) or when the season has none for it; null when the read failed */
    ratings?: TeamRatingRow | null;
    /** 'cfb-ratings-shelf' only: the team's weekly ratings, for how each rank moved; null with the flag off or when the read failed */
    shelfWeeks?: TeamRatingWeek[] | null;
    /** 'cfb-projected-schedule' (NFL: 'nfl-projected-schedule') only: the Schedule panel's rows; null with the flag off (no read) or for a team with no rating this season */
    projSchedule?: ProjectedSchedule | null;
    /** 'season-target-tree' only: the tree's box for `?games=`; null with the flag off (no read), when the usage read failed or the team has no usage rows */
    targetTree?: SeasonTargetTree | null;
    /** 'similar-team-seasons' only: the past team-seasons closest to this one; null with the flag off (no read), before the league's first comparable season or when the read failed */
    similar?: SimilarTeamsRead | null;
}

export type SeasonTeamResult = { notFound: true } | SeasonTeamData;

export async function loadSeasonTeam(Astro: AstroGlobal, league: League): Promise<SeasonTeamResult> {
    Astro.locals.league = league;
    const { year, id } = Astro.params;
    if (!year || !id) {
        Astro.cache.set(false);
        return { notFound: true };
    }
    // A render around a failed read is never cached: set(false), and an explicit no-store, since set(false) alone emits no
    // header and Workers Caching holds a header-less 200 ~2 h. The reads that return null only on failure (ledger,
    // breakdowns, special teams, rating weeks, pass plays, game set, leaders) and a failed season schedule go through here, so the projected schedule's
    // maxAge further down can tell: a later cache.set({ maxAge }) re-enables Astro's cache (and its CDN-Cache-Control)
    // after a set(false), so it must not run once one of them has failed. Not yet here: vs-opponent (null on failure too),
    // and the tendencies, which can't yet tell a failure from no data.
    let noStore = false;
    const dontCache = () => {
        noStore = true;
        // the cache provider and response headers are absent under the Container API
        try { Astro.cache?.set(false); } catch { /* as above */ }
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    };
    // A valid empty season is cacheable. An unavailable table must be retried
    // on the next request without discarding the other teams or leaders.
    async function summaryRows<T>(read: Promise<T[]>): Promise<T[]> {
        try {
            return await read;
        } catch {
            dontCache();
            return [];
        }
    }
    let team: ESPNTeam | null = null;
    let teamSeason: SDVTeamSeasonInformation | null = null;
    let teamSummaries: SDVTeamSummary[] = [];
    try {
        team = await retrieveTeamInformation(id, league);
        if (!team?.id) {
            Astro.cache.set(false);
            return { notFound: true };
        }
        // Once ESPN confirms the team, the season schedule and summary are independent.
        // flag off: no `columns`, so the request and its cache key are unchanged
        const columns = isFeatureEnabled('five-factors', Astro.locals) ? [...teamSummaryColumns(league), ...fiveFactorColumns(turnoverLuckGated(league, Number(year), Astro.locals))] : undefined;
        [teamSeason, teamSummaries] = await Promise.all([
            retrieveTeamSeasonInformation(year, id, league),
            summaryRows(retrieveTeamSummaries({ season: Number(year), team_id: Number(id), league, columns, strict: true })),
        ]);
    } catch (e: any) {
        console.error(`ERROR while loading team information: ${e}, ${e.stack}`)
        Astro.cache.set(false);
        return { notFound: true };
    }
    // no record and no Schedule panel around a failed read: never keep that render
    if (teamSeason?.scheduleFailed) dontCache();
    // started before the player reads and awaited after them, so it overlaps them
    // instead of adding a round trip; it never rejects ([] on any failure). Flag
    // off: no request, and the player reads run exactly as before. The whole
    // season, not the one team: every team's row is the splits' rank population,
    // and one season-keyed read is shared by every team page in that season.
    const tendencies = isFeatureEnabled('team-splits', Astro.locals)
        ? retrieveTeamTendencies({ season: Number(year), league, columns: teamSplitColumns(league) })
        : undefined;
    // started before the player reads and awaited after them, as the tendency read is; never rejects (null on any failure)
    // an earlier season has (next to) no charted attempt: no read, so no panel and no uncacheable failure for nothing
    // the NFL's own flag ('nfl-pass-direction'), and its own first season: espn_pbp charts depth and direction from 2006
    const passDirectionOn = Number(year) >= passDirectionFirstSeason(league)
        && ((league === 'cfb' && isFeatureEnabled('team-pass-direction', Astro.locals)) || (league === 'nfl' && isFeatureEnabled('nfl-pass-direction', Astro.locals)));
    // 'nfl-target-depth': every target's air yards on the NFL panel's plays, from a second read a side
    const targetDepthOn = passDirectionOn && league === 'nfl' && isFeatureEnabled('nfl-target-depth', Astro.locals);
    const passPlaysRead = passDirectionOn ? retrieveTeamPassPlays(Number(year), id, league, ...(targetDepthOn ? [true] : [])) : undefined;
    // the same for the play tendencies ('nfl-team-tendencies')
    const tendenciesOn = league === 'nfl' && Number(year) >= PLAY_TENDENCIES_FIRST_SEASON && isFeatureEnabled('nfl-team-tendencies', Astro.locals);
    const playTendenciesRead = tendenciesOn ? retrieveTeamPlayTendencies(Number(year), id) : undefined;
    // the same for the breakdowns row; the college release starts in 2004, the NFL's in 1999: no read before it
    const breakdownsOn = Number(year) >= breakdownsFirstSeason(league)
        && ((league === 'cfb' && isFeatureEnabled('cfb-adjusted-breakdowns', Astro.locals)) || (league === 'nfl' && isFeatureEnabled('nfl-team-breakdowns', Astro.locals)));
    const breakdownsRead = breakdownsOn ? retrieveTeamAdjustedBreakdowns(Number(year), id, league, ...(league === 'cfb' && isFeatureEnabled('cfb-breakdowns-raw', Astro.locals) ? [true] : [])) : undefined;
    // the same for the special-teams row (the college release starts in 2014, the first season its constants were fitted on; the NFL's in 1999)
    const specialTeamsOn = Number(year) >= specialTeamsFirstSeason(league)
        && ((league === 'cfb' && isFeatureEnabled('cfb-special-teams-phase', Astro.locals)) || (league === 'nfl' && isFeatureEnabled('nfl-special-teams-phase', Astro.locals)));
    const specialTeamsRead = specialTeamsOn ? retrieveTeamSpecialTeamsPhase(Number(year), id, league) : undefined;
    // the same for the weekly ratings (a season the release does not cover answers [] and draws nothing); the NFL's own flag
    const ratingWeeksOn = (league === 'cfb' && isFeatureEnabled('cfb-rating-trajectory', Astro.locals))
        || (league === 'nfl' && isFeatureEnabled('nfl-rating-trajectory', Astro.locals));
    const shelfOn = league === 'cfb' && isFeatureEnabled('cfb-ratings-shelf', Astro.locals);
    const ratingWeeksRead = ratingWeeksOn || shelfOn ? retrieveTeamRatingsWeekly(Number(year), id, league) : undefined;
    // the same for the Ratings panel's row
    const ratingsRead = shelfOn ? retrieveTeamRatingRow(Number(year), id) : undefined;
    // the same for the past seasons like this one: one read a league, shared by every team page. Its failure is held here, so the
    // page keeps its other panels and an early rejection has a handler
    const similarOn = (league === 'cfb' || league === 'nfl') && Number(year) >= SIMILAR_TEAMS_FIRST_SEASON[league] && isFeatureEnabled('similar-team-seasons', Astro.locals);
    const similarRead = similarOn ? retrieveSimilarTeams(league, id, Number(year)).catch((e) => {
        // the status, not the message: that one carries the API's own answer
        console.error(`team page: the similar-seasons read failed: ${e instanceof SDVRequestError ? `HTTP ${e.status}` : e?.name}`);
        return null;
    }) : undefined;
    const leadersFor = (category: SummaryType, limit: number) => summaryRows(retrievePlayerSummaries(
        Number(year), category, Number(id), { sortBy: "plays", league, limit, strict: true },
    ));
    const [passers, rushers, receivers] = await Promise.all([
        leadersFor(SummaryType.PASSING, 10), leadersFor(SummaryType.RUSHING, 20), leadersFor(SummaryType.RECEIVING, 25),
    ]) as [SDVPassingSummary[], SDVRushingSummary[], SDVReceivingSummary[]];
    // The leaders card's headshot and ESPN link need ESPN athlete ids; the NFL tables carry gsis
    // ids, resolved through the crosswalk. Started here and awaited below, so it overlaps the reads
    // between; it never rejects. Before LEADER_HEADSHOT_FIRST_SEASON the card shows no photo and no
    // link whatever the id, so no read.
    const leaderIds = Number(year) >= LEADER_HEADSHOT_FIRST_SEASON ? [topByPlays(passers)?.player_id, topByPlays(rushers)?.player_id, topByPlays(receivers)?.player_id] : [];
    const leadersRead = leaderEspnIds(league, leaderIds, resolveEspnAthleteId);
    // started here and awaited below, beside the season summaries it is ranked with
    const gameSetOn = isFeatureEnabled('game-set-filter', Astro.locals);
    // the Schedule panel's scoring averages read the same season splits (one URL, one KV entry when both flags are on)
    // the NFL's projects as its pregame page does, so it needs that page's projection on too, and valid_games (below)
    const projScheduleOn = (league === 'cfb' && isFeatureEnabled('cfb-projected-schedule', Astro.locals))
        || (league === 'nfl' && isFeatureEnabled('nfl-projected-schedule', Astro.locals) && isFeatureEnabled('nfl-pregame-projection', Astro.locals));
    // the season target tree cuts its games by the same sets, from the same splits and membership reads
    const treeOn = isFeatureEnabled('season-target-tree', Astro.locals);
    // 'target-tree-epa' (and the league's own flag) adds target_epa to the read, only for a league with figures whose
    // usage table carries it (utils/targetEpaShade.ts)
    const treeEpa = treeOn && SEASON_TARGET_EPA.includes(league) && targetEpaEnabled(league, Astro.locals);
    const usageRead = treeOn ? retrieveTeamSeasonUsage(Number(year), id, league, treeEpa) : undefined;
    // the NFL's panel shows no projected score (utils/projectedSchedule.ts), so it reads no splits of its own
    const seasonSplits = gameSetOn || (projScheduleOn && league === 'cfb') || treeOn ? retrieveSeasonOpponentSplits(Number(year), league) : undefined;
    const opponentSplits = isFeatureEnabled('vs-opponent', Astro.locals) ? await retrieveTeamOpponentSplits(Number(year), id, league) : null;
    const ledgerOn = (league === 'cfb' && isFeatureEnabled('cfb-schedule-effect', Astro.locals))
        || (league === 'nfl' && isFeatureEnabled('nfl-schedule-effect', Astro.locals));
    const ledger = ledgerOn ? await retrieveTeamAdjustmentLedger(Number(year), id, league) : null;
    // a failed ledger read drops the panel: keep that render out of the cache, as the game-set read below does
    if (ledgerOn && ledger == null) {
        dontCache();
    }
    const breakdowns = breakdownsRead ? await breakdownsRead : null;
    // a failed read drops the table: keep that render out of the cache, as the ledger read does
    if (breakdownsOn && breakdowns == null) {
        dontCache();
    }
    const specialTeams = specialTeamsRead ? await specialTeamsRead : null;
    // a failed read drops the table: keep that render out of the cache, as the ledger read does
    if (specialTeamsOn && specialTeams == null) {
        dontCache();
    }
    const weeks = ratingWeeksRead ? await ratingWeeksRead : null;
    // the chart's rows and the Ratings panel's are one read; the chart is drawn whenever it gets rows, so only with its own flag
    const ratingWeeks = ratingWeeksOn ? weeks : null;
    const shelfWeeks = shelfOn ? weeks as TeamRatingWeek[] | null : null;
    // a failed read drops the chart and the panel's weekly columns: keep that render out of the cache, as the ledger read does
    if (ratingWeeksRead && weeks == null) {
        dontCache();
    }
    const ratings = await ratingsRead;
    // a failed read leaves the panel the summary row's one number: keep that render out of the cache, as the ledger read does
    if (ratings === null) {
        dontCache();
    }
    const similar = similarRead ? await similarRead : null;
    // a failed read drops the panel: keep that render out of the cache, as the ledger read does
    if (similarOn && similar == null) {
        dontCache();
    }
    const passPlays = passPlaysRead ? await passPlaysRead : null;
    // a failed pass-play read drops the panel (a failed air-yards read its aDOT column): keep that render out of the cache, as the ledger read does
    if (passDirectionOn && (passPlays == null || (targetDepthOn && !passPlays.targetAir))) {
        dontCache();
    }
    const tendencyPlays = playTendenciesRead ? await playTendenciesRead : null;
    // a failed play read drops the panel (a failed charting read its charted rows): keep that render out of the cache too
    if (tendenciesOn && (tendencyPlays == null || tendencyPlays.charted == null)) {
        dontCache();
    }
    const playTendencies = tendencyPlays && playTendencyTable(tendencyPlays, Number(year));
    const seasonTendencies = await tendencies;
    const teamTendency = seasonTendencies?.find((t) => String(t.pos_team_id) === id);
    // Nearby ranks ('rank-neighbors'): one season-wide read, the same URL (so the
    // same KV entry) for every team page of the season. Not made when the flag is
    // off, so the public page's reads are exactly today's.
    // The game-set panel reads the same URL for its team -> conference map, so one
    // read (one KV entry) serves both when both flags are on.
    const rankNeighbors = isFeatureEnabled('rank-neighbors', Astro.locals);
    // The Schedule panel's ratings and ranks are the same read's net_adj_epa columns.
    // College also reads the Five Factors' ranks there, for their ties; the NFL marks none, so its request is unchanged.
    const seasonColumns = league === 'cfb' && isFeatureEnabled('five-factors', Astro.locals)
        ? [...new Set([...TEAM_NEIGHBOR_METRICS, ...fiveFactorColumns(turnoverLuckGated(league, Number(year), Astro.locals))])] : TEAM_NEIGHBOR_METRICS;
    const neighborRows = rankNeighbors || gameSetOn || projScheduleOn || treeOn
        ? await summaryRows(retrieveTeamSummaries({ season: Number(year), columns: seasonColumns, league, withGames: projScheduleOn && league === 'nfl', strict: true }))
        : [];
    const neighborLists = teamNeighborLists(rankNeighbors ? neighborRows : [], id, league, Number(year));
    // the same read's ties, for the summary row's ranks (Five Factors)
    const seasonRows = neighborRows.filter((r) => Number(r.season) === Number(year));
    const summaryTies = tiesOfRow(teamSummaries[0], seasonRows.find((r) => String(r.team_id) === id), seasonColumns,
        rankTies(seasonRows, seasonColumns.map((m) => `${m}_rank`), league));
    const splits = await seasonSplits;
    const gameSet = gameSetOn && splits ? gameSetTable(splits, seasonTeams(neighborRows), id, gameSetOf(Astro.url.searchParams.get('games'), league), league) : null;
    // A failed season read drops the panel, and a failed membership read (no
    // season has zero teams) drops its ranks; never let Workers Caching keep that
    // render (a header-less 200 is held ~2 h), as routes/player.ts does.
    if (gameSetOn && (!splits || neighborRows.length === 0)) {
        dontCache();
    }
    const usage = usageRead ? await usageRead : null;
    const targetTree = treeOn ? seasonTargetTree(usage, splits, seasonTeams(neighborRows), id, gameSetOf(Astro.url.searchParams.get('games'), league), league) : null;
    // a failed usage read drops the panel, a failed splits read leaves it only "All Games", and a failed membership read drops
    // Conference and vs FBS from its select: keep each out of the cache
    const treeDegraded = treeOn && (usage == null || !splits || neighborRows.length === 0);
    if (treeDegraded) dontCache();
    // Only project with ratings for the requested season.
    const projRatings = projScheduleOn ? ratingsByTeam(neighborRows.filter((r) => Number(r.season) === Number(year))) : null;
    const projSchedule = projRatings && !teamSeason?.scheduleFailed ? projectedSchedule(teamSeason?.events ?? [], id, projRatings, splits ? scoringAverages(splits) : null, Date.now(), league) : null;
    // A failed leader read shows the no-photo image: keep that render out of the cache, as the game-set read does.
    const leaders = await leadersRead;
    if (leaders.failed) {
        dontCache();
    }
    // The page's own route cache is 3 days ('season'). A read that called dontCache() above already made it no-store;
    // leave that alone.
    if (projRatings && !noStore) {
        // the NFL panel reads no splits (no projected score), so only college's missing splits are a failed read; an NFL
        // team with no rating while others have one (week 1, before its own game) has no panel yet, but will within days
        if ((league === 'cfb' && !splits) || projRatings.size === 0 || (league === 'nfl' && !projSchedule)) {
            // a failed read, or a season with no ratings yet (the preseason), drops the panel or its projected scores: cache
            // that render for an hour, not the 3 days, and not no-store (every team page would go to the Worker until ratings exist)
            try { Astro.cache?.set({ maxAge: PROJ_RETRY_TTL_S, tags: ['season'] }); } catch { /* absent under the Container API */ }
        } else if (projSchedule && projSchedule.remaining.length > 0) {
            // a projection must not outlive its game: cache until a few hours after the next kickoff (never past the 3 days)
            try { Astro.cache?.set({ maxAge: projectionTtl(projSchedule.remaining, Date.now()), tags: ['season'] }); } catch { /* as above */ }
        }
    }
    return { league, year, id, team, teamSeason, teamSummaries, passers, rushers, receivers, leaderEspnIds: leaders.ids, opponentSplits, teamTendency, seasonTendencies, neighborLists, summaryTies, gameSet, ledger, passPlays, playTendencies, breakdowns, specialTeams, ratingWeeks, shelfWeeks, ratings, projSchedule, targetTree, similar };
}
