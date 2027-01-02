/**
 * Page-side step of /<league>/team/[id]: blazing-the-nets' loadTeamPage + assembleTeamPage over the
 * Data API. The three reads (season players, league context, the team's shots) are all identity:
 * one failing is a 503. A malformed id, a team_id the season's rows do not name, or a team with
 * no regular-season shots is a 404 (blazing: teamsFromShots(shots)[0] undefined -> notFound).
 * The roster is sorted server-side (?sort=, ?dir=, ?mode=pergame|totals, all whitelisted).
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, courtFor, placeholderFor } from '../../basketball/config';
import { isNcaaDashboards, memberSeasonsOf, withSeasonMembers } from '../../basketball/dashboards';
import { leagueContextFromRows, shotsFromRows } from '../../nba/adapters';
import { buildDashboard, type DashboardData } from '../../nba/dashboard';
import { shootingLine, type ShootingLine } from '../../nba/data/aggregate';
import type { PlaceholderLocation } from '../../nba/data/placeholder';
import { packLeague, packShots, type PackedLeague, type PackedShots, type ShotViewSetup } from '../../nba/shotViews';
import type { Court } from '../../basketball/config';
import type { Team } from '../../nba/data/teams';
import type { SortDir } from '../../nba/table';
import { ROSTER_COLUMNS, parseDir, parseMode, parseSort, rosterRows, sortRosterRows, teamsFromSeasonRows, type Mode, type RosterRow, type RosterSortKey } from '../../nba/tables';
import type { LineupShotsView } from '../../nba/lineupShots';
import { readLineupSum } from './lineupSum';
import { hasFactorPoints, hasFours, retrieveLeagueUnits, retrieveLineups, retrieveNcaaNames, type Gate } from '../../resources/lineups';
import type { UnitSize } from '../../utils/unitSizes';
import { retrieveConferenceRows, retrieveLeagueContextRows, retrieveScheduleTeamRows, retrieveSeasonPlayerRows, retrieveTeamShots, type SeasonPlayerRow } from '../../resources/nbaShots';
import { retrieveBioNames, retrieveOnOff } from '../../resources/onOff';
import { retrieveTeamPlayStyle } from '../../resources/playStyles';
import { hasTeamItg, retrieveTeamItg, type TeamItg } from '../../resources/insideTheGame';
import { retrieveTeamShotQuality, type ShotQualityRow } from '../../resources/shotQuality';
import { retrieveDepthLadder, type DepthLadderReads, type DepthLadderResult } from '../../resources/depthLadder';
import { parseTierView, scopeOf, type TierView } from '../../utils/depthLadder';
import { retrieveScheduleEffect } from '../../resources/bballScheduleEffect';
import type { BbScheduleEffect } from '../../utils/bballScheduleEffect';
import { retrieveLeagueGameRates } from '../../resources/teamSeason';
import { enoughForProfile, winProfile, type WinProfile } from '../../utils/winProfile';
import { oddsLines, winColumns, type SimDay } from '../../utils/oddsHistory';
import { spreadColumns } from '../../utils/winSpread';
import { retrieveTeamResume, retrieveTeamSims, type TeamResumeRow } from '../../resources/bracketology';
import { retrieveLeagueBreakdown, retrieveSituational, retrieveTeamGarbage } from '../../resources/situational';
import { neutralResults, type NeutralResults } from '../../utils/neutralCourt';
import { neededTeam, ranksWithout, type NeededTeam } from '../../utils/mostNeeded';
import { readNeeded } from '../../resources/mostNeeded';
import { retrieveRosterMoves } from '../../resources/rosterMoves';
import { rosterMoves, type RosterMoves } from '../../utils/rosterMoves';
import { possessionBreakdown, type PossessionBreakdown } from '../../utils/possessionBreakdown';
import { hasTwoForOne, retrieveTwoForOneSeason } from '../../resources/twoForOne';
import { twoForOneCard, type TwoForOneCard } from '../../utils/twoForOne';
import { retrieveTeamShotZones, type TeamZoneReads } from '../../resources/shotZones';
import { retrieveGameSetCounts, retrieveTeamLuck, retrieveTeamSeason, type GameSetCountReads, type TeamSeasonReads } from '../../resources/teamSeason';
import type { GroupRow, TeamGroupRow } from '../../resources/nbaShots';
import { scopeTrendRows, trendBoard, type TrendBoard, type TrendScope } from '../../utils/teamTrend';
import { retrieveTeamGameFlow, type FlowRow } from '../../resources/bballGameLogs';
import { retrieveScheduleContext, type ScheduleContextReads } from '../../resources/bballScheduleContext';
import { scheduleRows } from '../../utils/teamSeason';
import { bbGameSetOf, isSummedSet, type BbGameSet } from '../../utils/bballGameSet';
import { retrieveTeamRankRows } from '../../resources/bballNeighbors';
import { bballTeamNeighborLists } from '../../utils/bballNeighbors';
import type { NeighborList } from '../../utils/neighbors';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { setNoindex } from '../../utils/seo';
import { DEFAULT_X, DEFAULT_Y, parseAxis, type LineupAxes } from '../../utils/lineupAxes';
import { axisKeys, parseBasis, parseGate, parseLineupSort, parseUnit, playerNames, playerPages, sortUnits, unitLabels, type LineupsTab } from '../../utils/lineups';
import { parseWowy, wowyLines, type OnOffTab } from '../../utils/onOff';
import { GARBAGE_PARAM, garbageOnOff, garbageUnits, type GarbageTab } from '../../utils/garbageFree';
import { nameRows, parseSituation, situationsFor, type SituationsTab } from '../../utils/situations';
import type { BasketballLeague } from '../../utils/league';
import { teamPlayStyles, type PlayStyleChip } from '../../utils/playStyles';
import { playerCache, setCache, uncacheable } from './cache';
import { readLineupShots } from './lineupShots';
import { readCoverageNote, resolveBasketballSeason } from './season';
import { readShotViews, shotViewsOn } from './shotViews';
import { retrieveTeamOpponents } from '../../resources/shotViews';

export interface BasketballTeamParams {
    season: number;
    seasons: number[];
    current: number;
    q: string;
    team: Team;
    line: ShootingLine;
    roster: RosterRow[];
    /** null only with `empty` */
    dashboard: DashboardData | null;
    sort: RosterSortKey;
    dir: SortDir;
    mode: Mode;
    /** a college season's shot_coverage sentence (D24); absent for the NBA/WNBA */
    coverage?: string | null;
    /** college: a season member with no linked shot */
    empty?: true;
    /** college (R-S14): a member whose placed shots name no player (New Orleans 2443): the dashboard, no roster, no players link */
    noPlayers?: true;
    /** ACC-2026-0531, only with 'bball-shot-views' on: what the shot charts under the shared controls draw from */
    shotViews?: TeamShotViews;
    /** BB-G52, only with 'bball-lineup-shotchart' on: the lineup ON/OFF shot chart */
    lineupShots?: LineupShotsView;
    /** BB-G5, only with 'bball-team-season' on: the season block's reads; null when one failed (the block says so) */
    seasonBlock?: TeamSeasonReads | null;
    /** BB-G3, only with 'bball-lineups' on: the Lineups tab's controls and units; `units` null when a read failed */
    lineups?: LineupsTab;
    /** BB-G4, only with 'bball-on-off' on: the On/Off and WOWY section; `players` null when a read failed */
    onOff?: OnOffTab;
    /** only with 'bball-garbage-free' on: whether ?garbage=out is asked, and then the On/Off rows and fives without garbage time; `reads` null when a read failed */
    garbage?: GarbageTab;
    /** BB-G25, only with 'bball-situational' on: the Situations section's control and rows; `reads` null when a read failed */
    situations?: SituationsTab;
    /** ACC-2026-0516, only with 'bball-win-profile' and the season block on: null when the read failed, 'none' with too few wins or losses,
     *  'locked' (and no opponents read) for a reader without Plus once it launched */
    winProfile?: WinProfile | 'none' | 'locked' | null;
    /** ACC-2026-0507, college only, with 'bball-team-resume' on: the latest team sheet; null when the read failed, 'none' before the season's first */
    resume?: (TeamResumeRow & { as_of_date: string }) | 'none' | null;
    /** ACC-2026-0529, with 'bball-odds-history' on and the season simulated: a row a day, and whether this viewer gets the odds; rows null when the read failed */
    oddsHistory?: { rows: SimDay[] | null; odds: boolean };
    /** ACC-2026-0505, only with 'bball-possession-breakdown' on: null when the read failed, 'none' with no row for the team */
    breakdown?: PossessionBreakdown | 'none' | null;
    /** ACC-2026-0525, college only, with 'bball-roster-moves' on: who came, stayed and left; null when the read failed, absent with no row for the team */
    moves?: RosterMoves | null;
    /** ACC-2026-0724, men's college, with 'bball-neutral-results' and the season block on: null when the block's read failed, 'none' before the first game */
    neutralCourt?: NeutralResults | 'none' | null;
    /** ACC-2026-0724, men's college, with 'bball-most-needed' on and the team in the newest copy; `ranks` null when the ratings' read failed, absent for a team without one */
    mostNeeded?: NeededTeam & { ranks?: { now: number; without: number[] } | null };
    /** BB-G15, only with 'bball-poe' on: the team-season's shot quality rows (team and shooters); null when the read failed */
    poe?: ShotQualityRow[] | null;
    /** BB-G17, only with 'bball-play-styles' on, NBA only: the team's defensive play-style chip; null when the read failed */
    playStyles?: PlayStyleChip[] | null;
    /** BB-G51, only with 'bball-shot-profile' on: the team_shot_zones row and its season FGM/FTM (team_season_stats); null when a read failed */
    shotZones?: TeamZoneReads | null;
    /** 'bball-inside-the-game', NBA from 2025-26: zone defense and the team's qualified players; each table null when its read failed */
    itg?: TeamItg;
    /** BB-G14, only with 'bball-game-set' on too: the `?games=` set the block's game-set line shows */
    gameSet?: BbGameSet;
    /** BB-G14, a summed set only: its per-game possessions reads; null when one failed (the line says so) */
    gameSetCounts?: GameSetCountReads | null;
    /** BB-G50, only with 'bball-game-logs' on too: each game's game_flow row by ESPN game id; null when that read failed */
    teamFlow?: Map<string, FlowRow> | null;
    /** BB-G53, only with 'bball-schedule-context' on too: the lines, opponent strength and player box; each null when its read failed */
    scheduleContext?: ScheduleContextReads;
    /** BB-G12, only with 'bball-rank-neighbors' on: the nearby-rank lists; null when the read failed (the section says so) */
    neighbors?: NeighborList[] | null;
    /** BB-G61, only with 'bball-depth-ladder' on and a season with a ladder: the team's tiered players and the league shape; null when a read failed */
    depthLadder?: DepthLadderReads | null;
    /** BB-G61, college with the ladder: the ?tiers= view (Division I or the team's conference) */
    depthLadderView?: TierView;
    /** ACC-2026-0067, only with 'bball-team-trend' on too: the trend board; absent when the team has no row or the read failed */
    trend?: TrendView;
    /** BB-G62, only with 'bball-two-for-one' on, the pros only: the 2-for-1 card; null when its read failed, absent with nothing to show */
    twoForOne?: TwoForOneCard | null;
    /** B1.3, only with 'bball-schedule-effect' on, college only: the season Adj. EM split into raw margin, schedule and home court; null when its read failed, absent with nothing to show */
    scheduleEffect?: BbScheduleEffect | null;
}

/** The team dashboard's island props: every shot of the season, the league's context and the controls. */
export interface TeamShotViews { shots: PackedShots; league: PackedLeague; setup: ShotViewSetup; court: Court; placeholder: PlaceholderLocation | null }

export interface TrendView {
    board: TrendBoard;
    /** college only: the view, and the conference's short name (null: the team has no conference row, so the board is D-I) */
    scope?: { view: TrendScope; conference: string | null };
}

export type BasketballTeamPrep = { notFound: true } | { unavailable: true } | BasketballTeamParams;

const ROSTER_SORT_KEYS = ROSTER_COLUMNS.map((c) => c.key);

export async function prepareBasketballTeam(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballTeamPrep> {
    Astro.locals.league = league;
    const id = Astro.params.id ?? '';
    if (!/^\d{1,10}$/.test(id)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const teamId = Number(id);
    const resolved = resolveBasketballSeason(Astro, league);
    const { season } = resolved;
    const sortKeys = BASKETBALL[league].hidePie ? ROSTER_SORT_KEYS.filter((k) => k !== 'pie') : ROSTER_SORT_KEYS;
    const sort = parseSort(sortKeys, Astro.url.searchParams.get('sort'), 'fga');
    const dir = parseDir(Astro.url.searchParams.get('dir'));
    const mode = parseMode(Astro.url.searchParams.get('mode'));

    const coverageP = readCoverageNote(league, season);
    // college (D43/D47, R7): membership decides the page, so its two reads start beside the identity reads
    const membershipP = isNcaaDashboards(league) ? Promise.all([retrieveConferenceRows(season, league), retrieveScheduleTeamRows(season, league)]) : null;
    membershipP?.catch(() => {}); // handled below; this only keeps an early unavailable return from leaving an unhandled rejection
    const viewsOn = shotViewsOn(Astro); // ACC-2026-0531: the shots are read with their clock, for the garbage-time filter
    const reads = await Promise.allSettled([retrieveSeasonPlayerRows(season, league), retrieveLeagueContextRows(season, league), retrieveTeamShots(season, teamId, league, ...(viewsOn ? [true] : []))]);
    const [playersR, contextR, shotsR] = reads;
    for (const [name, r] of [['season players', playersR], ['league context', contextR], ['team shots', shotsR]] as const) {
        if (r.status === 'rejected') {
            console.error(`ERROR while loading ${name} for team ${teamId}, ${season}: ${r.reason}`);
            uncacheable(Astro);
            return { unavailable: true };
        }
    }
    if (playersR.status !== 'fulfilled' || contextR.status !== 'fulfilled' || shotsR.status !== 'fulfilled') return { unavailable: true };

    const rows = playersR.value;
    const team = teamsFromSeasonRows(rows, season, league).find((t) => t.team_id === teamId);
    const shots = shotsFromRows(shotsR.value);
    const coverage = await coverageP;
    // R-S14: membership + placed shots decide the page, not season-player rows (an NBA/WNBA team with shots always has rows)
    const hasShots = shots.length > 0;
    let member: Team | undefined = team;
    let conferences: { teams: TeamGroupRow[]; groups: GroupRow[] } | undefined;
    if (membershipP) {
        // a season MEMBER with no linked shot is a page that says so; a non-member is a 404 with or without shots (Hartford 2026:
        // ESPN lists it, no conference row), as the index leaves it out. A failed read is the 503 (R-P12): never "gone".
        try {
            const [c, games] = await membershipP;
            conferences = c;
            member = withSeasonMembers(team ? [team] : [], c.teams, games, season, league).find((t) => t.team_id === teamId);
        } catch (e) {
            console.error(`ERROR while reading the ${league} ${season} membership for team ${teamId}: ${teamReadError(e)}`);
            uncacheable(Astro);
            return { unavailable: true };
        }
    }
    if (!member || (!membershipP && !hasShots)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    setCache(Astro, playerCache(league));
    if (coverage === undefined) uncacheable(Astro);
    // read only once the page will render: a 404 or 503 never spends the five reads
    const flagged = isFeatureEnabled('bball-team-season', Astro.locals);
    const lineupsOn = isFeatureEnabled('bball-lineups', Astro.locals);
    const onOffOn = isFeatureEnabled('bball-on-off', Astro.locals);
    const situationsOn = isFeatureEnabled('bball-situational', Astro.locals);
    const garbageOn = (onOffOn || lineupsOn) && isFeatureEnabled('bball-garbage-free', Astro.locals);
    const resumeOn = isNcaaDashboards(league) && isFeatureEnabled('bball-team-resume', Astro.locals); // ACC-2026-0507
    const outlookOn = isFeatureEnabled('bball-odds-history', Astro.locals); // ACC-2026-0529; college's odds are Plus's, as on the bracketology page
    const breakdownOn = isFeatureEnabled('bball-possession-breakdown', Astro.locals); // ACC-2026-0505
    const movesOn = isNcaaDashboards(league) && isFeatureEnabled('bball-roster-moves', Astro.locals); // ACC-2026-0525
    const neutralOn = league === 'mbb' && flagged && isFeatureEnabled('bball-neutral-results', Astro.locals); // ACC-2026-0724: measured on the men's games only
    const neededOn = league === 'mbb' && isFeatureEnabled('bball-most-needed', Astro.locals);
    const poeOn = isFeatureEnabled('bball-poe', Astro.locals); // BB-G15
    const stylesOn = isFeatureEnabled('bball-play-styles', Astro.locals) && league === 'nba'; // BB-G17: only the NBA has team styles
    const zonesOn = isFeatureEnabled('bball-shot-profile', Astro.locals); // BB-G51
    const ladderOn = isFeatureEnabled('bball-depth-ladder', Astro.locals) && (!isNcaaDashboards(league) || isFeatureEnabled('bball-depth-ladder-college', Astro.locals)); // BB-G61
    // college pages pick Division I or conference tiers; the pros' ladder is league-wide only and never reads ?tiers=
    const ladderView = ladderOn && isNcaaDashboards(league) ? parseTierView(Astro.url.searchParams.get('tiers')) : undefined;
    // ACC-2026-0067: the trend board's one read rides inside the season block's flag; college reads ?trend=
    const trendOn = flagged && isFeatureEnabled('bball-team-trend', Astro.locals);
    const trendScope: TrendScope | undefined = trendOn && conferences ? (Astro.url.searchParams.get('trend') === 'd1' ? 'd1' : 'conference') : undefined;
    const nearby = isFeatureEnabled('bball-rank-neighbors', Astro.locals); // BB-G12, started with the block's reads
    const neighborsP = nearby ? readTeamNeighbors(league, season, teamId, resolved.q) : undefined;
    // Inside the Game: started with the block's reads; each table settles on its own (resources/insideTheGame.ts)
    const itgP = isFeatureEnabled('bball-inside-the-game', Astro.locals) && hasTeamItg(league, season) ? retrieveTeamItg(league, season, teamId) : undefined;
    const twoForOneOn = hasTwoForOne(league) && isFeatureEnabled('bball-two-for-one', Astro.locals); // BB-G62
    const effectOn = isNcaaDashboards(league) && isFeatureEnabled('bball-schedule-effect', Astro.locals); // B1.3
    const [seasonBlock, lineups, onOff, situations, poe, shotZones, playStyles, depthLadder, trend, twoForOne, scheduleEffect, breakdown, resume, outlook, moves, garbage, needed] = await Promise.all([
        flagged ? readSeasonBlock(league, season, teamId, neutralOn) : undefined,
        lineupsOn ? readLineups(Astro, league, season, teamId, rows) : undefined,
        onOffOn ? readOnOff(Astro, league, season, teamId, rows) : undefined,
        situationsOn ? readSituations(Astro, league, season, teamId, rows) : undefined,
        poeOn ? readTeamPoe(league, season, teamId) : undefined,
        zonesOn ? readTeamShotZones(league, season, teamId) : undefined,
        stylesOn ? readTeamPlayStyles(season, teamId) : undefined,
        ladderOn ? readDepthLadder(league, season, teamId, ladderView ? scopeOf(ladderView) : 'league') : undefined,
        trendOn ? readTrend(league, season, teamId, conferences, trendScope) : undefined,
        twoForOneOn ? readTwoForOne(league, season, teamId) : undefined,
        effectOn ? readScheduleEffect(league, season, teamId) : undefined,
        breakdownOn ? readBreakdown(league, season, teamId) : undefined,
        resumeOn ? readResume(league, season, teamId) : undefined,
        outlookOn ? readOutlook(league, season, teamId, Astro.locals) : undefined,
        movesOn ? readRosterMoves(league, season, teamId) : undefined,
        garbageOn ? readGarbage(Astro, league, season, teamId, rows) : undefined,
        neededOn ? readMostNeeded(league, season, teamId) : undefined,
    ]);
    // the block and the tabs are decorative: a failed read renders the rest of the page, never cached
    if (seasonBlock === null || lineups?.units === null || lineups?.sumFailed || lineups?.axes?.league === null || onOff?.players === null || situations?.reads === null || breakdown === null || resume === null || outlook?.rows === null || moves === null || garbage?.reads === null || needed?.ranks === null || poe === null || shotZones === null || playStyles === null || depthLadder === null || depthLadder === 'pending' || trend === null || twoForOne === null || scheduleEffect === null || scheduleEffect === 'pending') uncacheable(Astro);
    const neighbors = await neighborsP;
    if (neighbors === null) uncacheable(Astro);
    const itg = await itgP;
    if (itg && Object.values(itg).includes(null)) uncacheable(Astro);
    // BB-G14 rides on the block's reads; a summed set (wins, losses, last N, conference) adds the per-game possessions reads. Off,
    // ?games= is never read
    const gameSet = flagged && isFeatureEnabled('bball-game-set', Astro.locals) ? bbGameSetOf(Astro.url.searchParams.get('games')) : undefined;
    const gameSetCounts = gameSet && seasonBlock && isSummedSet(gameSet) ? await readGameSetCounts(league, season, teamId, gameSet === 'conference', gameSet === 'playoffs') : undefined;
    if (gameSetCounts === null) uncacheable(Astro);
    // BB-G50 rides on the block's schedule and rates, plus one game_flow read; off, nothing more is read
    const teamFlow = seasonBlock && isFeatureEnabled('bball-game-logs', Astro.locals) ? await readTeamFlow(league, season, teamId, seasonBlock) : undefined;
    if (teamFlow === null) uncacheable(Astro);
    // BB-G53 rides on the block's schedule: four more reads, each settling on its own (a failed one leaves its columns out
    // and the page uncached); no schedule, or off, and nothing more is read
    const scheduleContext = seasonBlock && seasonBlock.games.length > 0 && isFeatureEnabled('bball-schedule-context', Astro.locals)
        ? await retrieveScheduleContext(league, season, espnIdOf(league, season, teamId)) : undefined;
    if (scheduleContext && (!scheduleContext.lines || !scheduleContext.strength || !scheduleContext.box || !scheduleContext.proj)) uncacheable(Astro);
    // ACC-2026-0516 rides on the block's schedule and rates, plus the season's game rates for the opponents'
    const profile = seasonBlock && isFeatureEnabled('bball-win-profile', Astro.locals) ? await readWinProfile(league, season, espnIdOf(league, season, teamId), seasonBlock)
        : seasonBlock && isFlagLive('bball-win-profile', Astro.locals)
            ? (enoughForProfile(scheduleRows(seasonBlock.games, seasonBlock.gameRates, espnIdOf(league, season, teamId))) ? 'locked' as const : 'none' as const) : undefined;
    if (profile === null) uncacheable(Astro);
    const neutralCourt = !neutralOn ? undefined : seasonBlock ? readNeutralCourt(season, espnIdOf(league, season, teamId), seasonBlock) : null;
    const block = { ...(itg ? { itg } : {}), ...(flagged ? { seasonBlock, ...(gameSet ? { gameSet } : {}), ...(gameSetCounts !== undefined ? { gameSetCounts } : {}), ...(teamFlow !== undefined ? { teamFlow } : {}), ...(scheduleContext ? { scheduleContext } : {}), ...(trend ? { trend } : {}) } : {}), ...(lineupsOn ? { lineups } : {}), ...(onOffOn ? { onOff } : {}), ...(situationsOn ? { situations } : {}), ...(garbage ? { garbage } : {}), ...(profile !== undefined ? { winProfile: profile } : {}), ...(breakdown !== undefined ? { breakdown } : {}), ...(resume !== undefined ? { resume } : {}), ...(moves !== undefined ? { moves } : {}), ...(neutralCourt !== undefined ? { neutralCourt } : {}), ...(needed ? { mostNeeded: needed } : {}), ...(outlook?.rows === null || outlook?.rows.length ? { oddsHistory: outlook } : {}), ...(poeOn ? { poe } : {}), ...(zonesOn ? { shotZones } : {}), ...(stylesOn ? { playStyles } : {}), ...(nearby ? { neighbors } : {}), ...(depthLadder !== undefined && depthLadder !== 'none' && depthLadder !== 'pending' ? { depthLadder, ...(ladderView ? { depthLadderView: ladderView } : {}) } : {}), ...(twoForOne !== undefined ? { twoForOne } : {}), ...(scheduleEffect !== undefined && scheduleEffect !== 'none' && scheduleEffect !== 'pending' ? { scheduleEffect } : {}) };
    // the picker lists only the franchise's seasons (Golden State: 2025-2026), so no option is a 404; the NBA's: all of them;
    // college: the team's member seasons (R-P11), already filtered from resolved.seasons
    const members = memberSeasonsOf(league, teamId, season, resolved.seasons);
    const own = members ? undefined : BASKETBALL[league].teams.seasonsOf(teamId, season);
    const seasons = members ?? (own ? resolved.seasons.filter((s) => own.includes(s)) : resolved.seasons);
    if (!hasShots) {
        // a college member with no shots linked this season renders a one-line note: thin until its shots land
        setNoindex(Astro);
        return { ...resolved, seasons, team: member, line: shootingLine([]), roster: [], dashboard: null, sort, dir, mode, empty: true as const, coverage: coverage ?? null, ...block };
    }
    // BB-G52: read only with the flag on and only once the page will render; a failed read renders the rest, never cached
    const [lineupShots, views] = await Promise.all([
        isFeatureEnabled('bball-lineup-shotchart', Astro.locals) ? readLineupShots(Astro, league, season, teamId, rows, contextR.value) : undefined,
        viewsOn ? readShotViews(Astro, league, season, shotsR.value, shots, [teamId], retrieveTeamOpponents(league, season, teamId)) : undefined,
    ]);
    if (lineupShots?.status === 'error' || views?.failed) uncacheable(Astro);
    const context = leagueContextFromRows(contextR.value, viewsOn), court = courtFor(league, season), placeholder = placeholderFor(league, season);
    return {
        ...(lineupShots ? { lineupShots } : {}),
        ...(views ? { shotViews: { shots: packShots(views.shots), league: packLeague(context), setup: views.setup, court, placeholder } } : {}),
        ...resolved,
        seasons,
        team: member,
        line: shootingLine(shots),
        roster: sortRosterRows(rosterRows(rows, teamId), sort, dir, mode),
        dashboard: buildDashboard(shots, context, court, placeholder),
        sort, dir, mode,
        ...(isNcaaDashboards(league) ? { coverage: coverage ?? null } : {}),
        ...(team ? {} : { noPlayers: true as const }),
        ...block,
    };
}

export const espnIdOf = (league: BasketballLeague, season: number, teamId: number) => BASKETBALL[league].teams.inSeason(teamId, season)?.espn_id ?? (BASKETBALL[league].currentMembers ? teamId : 0);

/**
 * The trend board (ACC-2026-0067) from the league-season's team_luck rows: the pros' whole league (stats ids, named by the
 * season's team module), college the team's conference or, with `scope` 'd1' or no conference row, every team with a
 * conference row (team_luck also rates D-I's non-D-I opponents). Undefined: no row for the team (no board, cacheable);
 * null: the read failed (no board, not cached).
 */
async function readTrend(league: BasketballLeague, season: number, teamId: number, conferences: { teams: TeamGroupRow[]; groups: GroupRow[] } | undefined, scope: TrendScope | undefined): Promise<TrendView | null | undefined> {
    try {
        const rows = await retrieveTeamLuck(league, season);
        const abbrOf = (id: number) => BASKETBALL[league].teams.inSeason(id, season)?.tricode;
        if (!conferences) {
            const board = trendBoard(rows, teamId, abbrOf);
            return board ? { board } : undefined;
        }
        const scoped = scopeTrendRows(rows, conferences.teams, conferences.groups, teamId, scope ?? 'conference');
        const board = trendBoard(scoped.rows, teamId, abbrOf);
        return board ? { board, scope: { view: scoped.view, conference: scoped.conference } } : undefined;
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} trend board for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

function teamReadError(error: unknown): string {
    return error instanceof Error ? `${error}, ${error.stack}` : String(error);
}

/** The team game log's game_flow rows (BB-G50); null when the read failed (the log leaves its flow columns out). */
async function readTeamFlow(league: BasketballLeague, season: number, teamId: number, block: TeamSeasonReads): Promise<Map<string, FlowRow> | null> {
    const espnId = espnIdOf(league, season, teamId);
    try {
        return await retrieveTeamGameFlow(league, season, teamId, espnId, scheduleRows(block.games, block.gameRates, espnId));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} game flow for team ${teamId}: ${e}`);
        return null;
    }
}

/** BB-G12's lists from the season's one team_strength read; null when it failed. */
async function readTeamNeighbors(league: BasketballLeague, season: number, teamId: number, q: string): Promise<NeighborList[] | null> {
    try {
        return bballTeamNeighborLists(await retrieveTeamRankRows(league, season), teamId, league, season, q);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} nearby ranks for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** The season block's reads (BB-G5); null when any failed. The NBA/WNBA season tables are keyed by the stats id, the games by ESPN's. */
async function readSeasonBlock(league: BasketballLeague, season: number, teamId: number, attendance = false): Promise<TeamSeasonReads | null> {
    const espnId = espnIdOf(league, season, teamId);
    try {
        if (!espnId) throw new Error('no ESPN id for the team-season');
        return await retrieveTeamSeason(league, season, teamId, espnId, ...(attendance ? [true] : []));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} season block for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/**
 * The Lineups tab (BB-G3): ?unit=, ?basis=, ?min= and ?lsort=/?ldir=, the unit size's read over the gate, sorted, each
 * unit's names and player links; `units` null when a read failed.
 */
async function readLineups(Astro: AstroGlobal, league: BasketballLeague, season: number, teamId: number, rows: SeasonPlayerRow[]): Promise<LineupsTab> {
    const q = Astro.url.searchParams;
    // BB-G58: the points basis only once the producer's columns are in the table, never a "temporarily unavailable" tab; the four-man units the same
    const [points, fours] = await Promise.all([
        isFeatureEnabled('bball-factor-points', Astro.locals) && hasFactorPoints(league, season), isFeatureEnabled('bball-lineup-sizes', Astro.locals) && hasFours(league, season)]);
    if (fours === null) uncacheable(Astro);
    const unit = parseUnit(q.get('unit'), fours ?? false);
    const basis = parseBasis(q.get('basis'), league, points);
    const controls = { unit, basis, gate: parseGate(q.get('min'), league), sort: parseLineupSort(q.get('lsort'), basis), dir: parseDir(q.get('ldir')), points, ...(fours ? { fours } : {}) };
    try {
        const [read, sum, axes] = await Promise.all([
            retrieveLineups(league, season, teamId, unit, controls.gate, basis === 'points'), unit === 5 && basis === 'per100' ? readLineupSum(Astro, league, season) : undefined,
            isFeatureEnabled('bball-lineup-bubbles', Astro.locals) && isFeatureEnabled('bball-lineup-axes', Astro.locals) ? readLineupAxes(q, league, season, teamId, unit, controls.gate) : undefined,
        ]);
        const college = isNcaaDashboards(league);
        const units = sortUnits(read.units, controls.sort, controls.dir);
        // the season rows are ESPN-keyed in college: they name no unit (stats.ncaa.org ids), they only say which pages exist
        const names = playerNames(college ? [] : rows, read.names);
        return { ...controls, units, labels: unitLabels(units, names, playerPages(rows, college ? read.pairs ?? [] : undefined)), ...(sum ? { ratings: sum } : {}), ...(sum === null ? { sumFailed: true as const } : {}), ...(axes ? { axes } : {}) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} ${unit}-man lineups for team ${teamId}: ${teamReadError(e)}`);
        return { ...controls, units: null, labels: [] };
    }
}

/** 'bball-lineup-axes': ?x= and ?y=, and the league's units at those two stats without this team's; `league` null when the read failed. */
async function readLineupAxes(q: URLSearchParams, league: BasketballLeague, season: number, teamId: number, unit: UnitSize, gate: Gate): Promise<LineupAxes> {
    const keys = axisKeys(league), x = parseAxis(q.get('x'), keys, DEFAULT_X), y = parseAxis(q.get('y'), keys, DEFAULT_Y);
    try {
        const rows = await retrieveLeagueUnits(league, season, unit, gate, [x, y]);
        return { x, y, league: rows.flatMap((r): [number, number][] => (Number(r.team_id) === teamId || r[x] == null || r[y] == null ? [] : [[Number(r[x]), Number(r[y])]])) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} ${unit}-man units of the league: ${teamReadError(e)}`);
        return { x, y, league: null };
    }
}

/**
 * The On/Off and WOWY section (BB-G4): the two reads, ?wowy= and that player's pairs, ?onoff=all, the names; `players`
 * null when a read failed. A pro with no season row (no shot attempt) is named by one player_bio read, made only then.
 */
async function readOnOff(Astro: AstroGlobal, league: BasketballLeague, season: number, teamId: number, rows: SeasonPlayerRow[]): Promise<OnOffTab> {
    const all = Astro.url.searchParams.get('onoff') === 'all';
    try {
        const read = await retrieveOnOff(league, season, teamId);
        const wowy = parseWowy(Astro.url.searchParams.get('wowy'), read.players);
        const college = isNcaaDashboards(league);
        // the season rows are ESPN-keyed in college: never mix them with the stats.ncaa.org ids
        const names = playerNames(college ? [] : rows, read.names);
        const missing = read.players.map((p) => String(p.player_id)).filter((id) => !names.has(id));
        if (!college && missing.length) {
            // decorative: a failed name read leaves the #<id> stand-ins, never the section
            const bio = await retrieveBioNames(league, season).catch((e) => (console.error(`ERROR while naming the ${league} ${season} on/off ids ${missing.join(',')}: ${e}`), []));
            for (const r of bio) if (r.player_name && missing.includes(String(r.player_id))) names.set(String(r.player_id), r.player_name);
        }
        return { players: read.players, names, wowy, lines: wowyLines(read.pairs, wowy), all };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} on/off for team ${teamId}: ${teamReadError(e)}`);
        return { players: null, names: new Map(), wowy: null, lines: [], all };
    }
}

/** The win profile (ACC-2026-0516) from the season block's games; null when the opponents' read failed. */
async function readWinProfile(league: BasketballLeague, season: number, espnId: number, block: TeamSeasonReads): Promise<WinProfile | 'none' | null> {
    try {
        return winProfile(scheduleRows(block.games, block.gameRates, espnId), await retrieveLeagueGameRates(league, season)) ?? 'none';
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} game rates for team ${espnId}'s win profile: ${teamReadError(e)}`);
        return null;
    }
}

/** ACC-2026-0724: the season block's games as if on a neutral court. */
function readNeutralCourt(season: number, espnId: number, block: TeamSeasonReads): NeutralResults | 'none' {
    const crowds = new Map(block.games.map((g) => [String(g.id), g.attendance == null ? null : Number(g.attendance)]));
    return neutralResults(scheduleRows(block.games, block.gameRates, espnId), crowds, season) ?? 'none';
}

/** ACC-2026-0724: the newest copy's players (resources/mostNeeded.ts), and the team's rank without each from the season's team ratings; undefined for a team it does not have. */
async function readMostNeeded(league: BasketballLeague, season: number, teamId: number): Promise<BasketballTeamParams['mostNeeded']> {
    const team = neededTeam(await readNeeded(), season, teamId);
    if (!team) return undefined;
    try {
        const ranks = ranksWithout(await retrieveTeamRankRows(league, season), teamId, team);
        return { ...team, ...(ranks ? { ranks } : {}) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} team ratings for team ${teamId}'s most needed players: ${teamReadError(e)}`);
        return { ...team, ranks: null };
    }
}

/** The team sheet (ACC-2026-0507), the season's latest day; null when the read failed. */
async function readResume(league: BasketballLeague, season: number, teamId: number): Promise<(TeamResumeRow & { as_of_date: string }) | 'none' | null> {
    try {
        return (await retrieveTeamResume(league, season, teamId)) ?? 'none';
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} team sheet for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

// Keep the requested columns and the chart's odds permission together. A failed read
// carries null rows so the route can show the outage and opt out of caching.
export async function readOutlook(league: BasketballLeague, season: number, teamId: number, locals: Partial<App.Locals>) {
    const odds = !isNcaaDashboards(league) || isFeatureEnabled('bball-bracketology-odds', locals);
    const columns = [...new Set([...winColumns(league), ...spreadColumns(league)])];
    if (odds) columns.push(...oddsLines(league).map((o) => o.key));
    try {
        return { odds, rows: await retrieveTeamSims(league, season, teamId, columns) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} simulations for team ${teamId}: ${teamReadError(e)}`);
        return { odds, rows: null };
    }
}

/** The possession breakdown (ACC-2026-0505): every team's split rows, for the ranks; null when the read failed. */
async function readBreakdown(league: BasketballLeague, season: number, teamId: number): Promise<PossessionBreakdown | 'none' | null> {
    try {
        return possessionBreakdown(await retrieveLeagueBreakdown(league, season), teamId, !isNcaaDashboards(league)) ?? 'none';
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} possession breakdown for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** The roster moves (ACC-2026-0525); undefined with no row for the team, null when the read failed. */
async function readRosterMoves(league: BasketballLeague, season: number, teamId: number): Promise<RosterMoves | null | undefined> {
    try {
        return rosterMoves(await retrieveRosterMoves(league, season, teamId)) ?? undefined;
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} roster moves for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** The Situations section (BB-G25): ?situation=, the three situational reads, the players' and units' names; `reads` null when a read failed. */
async function readSituations(Astro: AstroGlobal, league: BasketballLeague, season: number, teamId: number, rows: SeasonPlayerRow[]): Promise<SituationsTab> {
    const options = situationsFor(league, season);
    const situation = parseSituation(Astro.url.searchParams.get('situation'), options);
    try {
        const reads = await retrieveSituational(league, season, teamId, situation.family, situation.split);
        // the season rows are ESPN-keyed in college: never mix them with the units' and players' stats.ncaa.org ids
        const names = playerNames(isNcaaDashboards(league) ? [] : rows, reads.names);
        return { situation, options, reads, playerNames: nameRows(reads.players, names), unitLabels: unitLabels(reads.units, names) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} ${situation.key} situational splits for team ${teamId}: ${teamReadError(e)}`);
        return { situation, options, reads: null, playerNames: [], unitLabels: [] };
    }
}

/** ?garbage=out ('bball-garbage-free'): the On/Off rows and the fives without garbage time; nothing is read until it is asked. `reads` null when a read failed. */
async function readGarbage(Astro: AstroGlobal, league: BasketballLeague, season: number, teamId: number, rows: SeasonPlayerRow[]): Promise<GarbageTab> {
    if (Astro.url.searchParams.get(GARBAGE_PARAM) !== 'out') return { out: false };
    try {
        const [r, ncaa] = await Promise.all([retrieveTeamGarbage(league, season, teamId), retrieveNcaaNames(league, season, teamId)]);
        const units = garbageUnits(r.units, r.everyUnit), names = playerNames(isNcaaDashboards(league) ? [] : rows, ncaa);
        return { out: true, reads: { players: garbageOnOff(r.team, r.players, r.everyPlayer), names, units, labels: unitLabels(r.units, names) } };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} splits without garbage time for team ${teamId}: ${teamReadError(e)}`);
        return { out: true, reads: null };
    }
}

/** BB-G17's read (the stats.nba.com team id, the page's) as the defensive chip; null when it failed. */
async function readTeamPlayStyles(season: number, teamId: number): Promise<PlayStyleChip[] | null> {
    try {
        return teamPlayStyles(await retrieveTeamPlayStyle(season, teamId));
    } catch (e) {
        console.error(`ERROR while loading the nba ${season} play style for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** BB-G61's reads, keyed like the season tables (resources/depthLadder.ts: 'none' / 'pending' are no section); null when a read failed. */
async function readDepthLadder(league: BasketballLeague, season: number, teamId: number, scope: 'league' | 'conference'): Promise<DepthLadderResult | null> {
    try {
        return await retrieveDepthLadder(league, season, teamId, scope);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} depth ladder for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** BB-G62's card from the league-season's one read; undefined with no possession to show (a season or league not loaded yet), null when the read failed. */
async function readTwoForOne(league: BasketballLeague, season: number, teamId: number): Promise<TwoForOneCard | null | undefined> {
    try {
        const rows = await retrieveTwoForOneSeason(league, season);
        return rows === 'pending' ? undefined : twoForOneCard(rows, teamId) ?? undefined;
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} 2-for-1s for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** B1.3's read by the ESPN team id (resources/bballScheduleEffect.ts: 'none' / 'pending' are no section); null when it failed. */
async function readScheduleEffect(league: 'mbb' | 'wbb', season: number, teamId: number): Promise<BbScheduleEffect | 'none' | 'pending' | null> {
    try {
        return await retrieveScheduleEffect(league, season, espnIdOf(league, season, teamId));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} schedule effect for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** BB-G15's read, keyed like the season tables (the stats id for the NBA/WNBA, ESPN's in college); null when it failed. */
async function readTeamPoe(league: BasketballLeague, season: number, teamId: number): Promise<ShotQualityRow[] | null> {
    try {
        return await retrieveTeamShotQuality(league, season, teamId);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} shot quality for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** BB-G51's reads, keyed like the season tables (the stats id for the NBA/WNBA, ESPN's in college); null when one failed. */
async function readTeamShotZones(league: BasketballLeague, season: number, teamId: number): Promise<TeamZoneReads | null> {
    try {
        return await retrieveTeamShotZones(league, season, teamId);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} shot zones for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}

/** BB-G14's summed-set reads (the per-game possessions rows and their game-id map); null when any failed (the line says so). */
async function readGameSetCounts(league: BasketballLeague, season: number, teamId: number, conference: boolean, playoffs: boolean): Promise<GameSetCountReads | null> {
    try {
        return await retrieveGameSetCounts(league, season, teamId, espnIdOf(league, season, teamId), conference, playoffs);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} game-set counts for team ${teamId}: ${teamReadError(e)}`);
        return null;
    }
}
