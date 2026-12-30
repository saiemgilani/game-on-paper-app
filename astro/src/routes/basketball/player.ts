/**
 * Page-side step of /<league>/players/[id]: blazing-the-nets' loadPlayerPage + assemblePlayerPage
 * over the Data API. Mirrors routes/player.ts: the prep is testable, the page file stays
 * short, a malformed id is a 404 before any read, the identity-bearing reads (season players,
 * league context, his shots) must succeed or the page is a 503, and the decorative reads
 * (games, his seasons) degrade and turn caching off.
 */
import type { AstroGlobal } from 'astro';
import { retrieveCollegeRanks, retrieveLeagueRanks } from '../../resources/leagueRanks';
import { boardDepth, collegeRanks, leagueRanks, type CollegeRanks, type LeagueRanks } from '../../utils/leagueRanks';
import { courtFor, placeholderFor, rankMins } from '../../basketball/config';
import { isNcaaDashboards } from '../../basketball/dashboards';
import { headshotsFromRows, leagueContextFromRows, playerGamesFromRows, playerSeasonsFromRows, shotsFromRows, teamsOfPlayer } from '../../nba/adapters';
import type { PlayerExplorerData } from '../nba/explorer';
import { shootingLine, type ShootingLine } from '../../nba/data/aggregate';
import { COURT } from '../../nba/data/court';
import { placeholderSplit } from '../../nba/data/placeholder';
import type { PlayerSeason } from '../../nba/data/players';
import { rankSummaries, type RankMins, type RankSummary } from '../../nba/data/ranks';
import { retrievePlayerSituational } from '../../resources/situational';
import { retrieveLeagueContextRows, retrievePlayerGameRows, retrievePlayerSeasons, retrievePlayerShots, retrieveSeasonPlayerRows, type SeasonPlayerRow } from '../../resources/nbaShots';
import { retrievePlayerImpactCareer, retrievePlayerWarCareer } from '../../resources/playerCareer';
import { retrievePlayerImpact, type PlayerImpactRow } from '../../resources/playerImpact';
import { retrievePlayerOnOff } from '../../resources/playerOnOff';
import { MATCHUPS_FROM, PLAYER_PLAY_STYLE_LEAGUES, retrieveGuarded, retrievePlayerPlayStyle, retrievePlayStyleHistory, retrieveSimilarPool } from '../../resources/playStyles';
import { retrieveImpactFactors } from '../../resources/impactFactors';
import type { ImpactParts } from '../../utils/impactFactors';
import { guardedTable, roleHistory, type GuardedTable, type RoleSeason } from '../../utils/playerRoles';
import { PRO_LEAGUES } from '../../utils/league';
import { parseSimilar, similarPlayers, type SimilarChoice, type SimilarPlayers } from '../../utils/similarPlayers';
import { hasMatchups, hasPlayTypes, retrievePlayerHustle, retrievePlayerMatchupRollup, retrievePlayerSynergy, retrievePlayerTopMatchups, type HustleRow, type MatchupRollupRow, type MatchupRow, type SynergyRow } from '../../resources/playerPlayTypes';
import { currentImpactFlag, hasCurrentImpact, retrieveCurrentImpact, type CurrentImpactRow } from '../../resources/currentImpact';
import { hasEpv, retrievePlayerEpv, retrievePlayerWar, type EpvPlayerSeasonRow, type PlayerWarRow } from '../../resources/playerWar';
import { retrievePlayerShotQuality, type ShotQualityRow } from '../../resources/shotQuality';
import { playerTables, retrievePlayerItg, type PlayerItg } from '../../resources/insideTheGame';
import { retrieveNcaaPlayerId, retrievePlayerShotZones, retrieveSeasonFt, retrieveTeamPlayerShotZones, type SeasonFt, type ShotZoneRow } from '../../resources/shotZones';
import { retrievePlayerGameLog, type PlayerLogReads } from '../../resources/bballGameLogs';
import { bbGameSetOf, type BbGameSet } from '../../utils/bballGameSet';
import { hasPlusView, isFeatureEnabled, isFlagLive, isPlusLaunched } from '../../utils/features';
import { isThinPlayerSeason, seasonFga, setNoindex } from '../../utils/seo';
import { impactShown } from '../../utils/playerImpact';
import { collegePlayerRows } from '../../utils/shotProfile';
import type { BasketballLeague } from '../../utils/league';
import { parseSituation, situationsFor, type PlayerSituationsTab } from '../../utils/situations';
import { espnPartners, topPartners, type PlayerOnOff } from '../../utils/playerOnOff';
import { playerPlayStyles, type PlayStyleChip } from '../../utils/playStyles';
import { playerCache, setCache, uncacheable } from './cache';
import { readCoverageNote, resolveBasketballSeason } from './season';
import { readShotViews, shotViewsOn } from './shotViews';
import { packLeague } from '../../nba/shotViews';

export interface BasketballPlayerParams {
    season: number;
    seasons: number[];
    current: number;
    q: string;
    player: PlayerSeason;
    line: ShootingLine;
    /** Tricodes of every team he shot for, most attempts first. */
    teams: string[];
    headshot: string | null;
    prev: PlayerSeason | null;
    next: PlayerSeason | null;
    explorer: PlayerExplorerData;
    ranks: RankSummary[];
    /** the league-season's rank bars (rankMins): the NBA's 100 FGA / 50 3PA, scaled by season length */
    min: RankMins;
    /** Seasons he took a regular-season shot in (the picker); just this one when that read failed. */
    hisSeasons: number[];
    /** D29: the season's shots at the league's placeholder location, and all his shots (the page note); absent for the NBA */
    unlocated?: { count: number; total: number };
    /** a college season's shot_coverage sentence (D24); absent for the NBA/WNBA */
    coverage?: string | null;
    /** BB-G25, only with 'bball-situational' on: the Situations section's control and his split rows; `rows` null when the read failed */
    situations?: PlayerSituationsTab;
    /** BB-G15, only with 'bball-poe' on: his shot quality season rows (one per team); null when the read failed */
    poe?: ShotQualityRow[] | null;
    /** BB-G6, only with 'bball-impact' on: his impact rows (player_impact, college player_value); null when the read failed */
    impact?: PlayerImpactRow[] | null;
    /** With `impact`: the viewer lacks Plus, so the panel shows its BPM row alone */
    impactBpmOnly?: true;
    /** BB-G7, only with 'bball-player-on-off' on: his on/off rows and top partners; `teams` null when a read failed */
    onOff?: PlayerOnOff;
    /** BB-G17, only with 'bball-play-styles' on (the WNBA's also with 'wnba-play-styles'): the play-style chips; null when the read failed */
    playStyles?: PlayStyleChip[] | null;
    /** ACC-2026-0470, the pros, only with 'bball-impact-factors' and the Impact panel's own flag on: where his RAPM comes from; 'none' with no rating, null when the read failed */
    factors?: ImpactParts | 'none' | null;
    /** ACC-2026-0502, only with 'bball-player-roles' on: his archetypes by season; null when the read failed */
    roles?: RoleSeason[] | null;
    /** ACC-2026-0503, the same flag, NBA from 2017-18, Plus once it launches: who he guarded; 'none' with no matchup, null when a read failed */
    guarded?: GuardedTable | 'none' | null;
    /** ACC-2026-0464, only with 'bball-similar-players' on (the pros); 'none' when he plays too little to match; `all` false: the first three */
    similar?: { lists: SimilarPlayers | 'none' | null; all: boolean; choice: SimilarChoice };
    /** BB-G27, only with 'bball-war' on: his player_war rows; null when the read failed */
    war?: PlayerWarRow[] | null;
    /** BB-G27, only with 'bball-war' on and a season from 2021-22: his epv_player_seasons row; null when the read failed */
    epv?: EpvPlayerSeasonRow[] | null;
    /** BB-G19, only with 'bball-play-types' on and an NBA season from 2015-16: his Synergy, hustle and (from 2017-18) matchup rows */
    playTypes?: PlayerPlayTypes;
    /** BB-G54, only with 'bball-career' on: every season of his player_war rows and (NBA/WNBA) player_impact rows; a failed read is null */
    career?: { war: PlayerWarRow[] | null; impact?: PlayerImpactRow[] | null };
    /** ACC-2026-0530, only with 'bball-player-ranks' on (the pros): every season's place in the league's counting stats; 'none' with none, null when the read failed */
    leaguePlaces?: LeagueRanks | 'none' | null;
    /** ACC-2026-0530, college only, with 'bball-college-ranks' on: every season's places in Division I and the conference; 'none' with none, null when the read failed */
    collegePlaces?: CollegeRanks | 'none' | null;
    /** BB-G51, only with 'bball-shot-profile' on: his player_shot_zones rows (one per team; college: by his ncaa_player_crosswalk id, none without a pair); null when a read failed */
    zones?: ShotZoneRow[] | null;
    /** BB-G51, with `zones`: his season FGM and FTM from player_season_stats, the split's free throws; null when there are none or a read failed */
    zonesFt?: SeasonFt | null;
    /** BB-G56, only with 'bball-current-impact' on and an NBA season from 2006-07 (the WNBA: 'wnba-current-impact', 2007 on): his player_impact rows (the season
     *  rating) and his latest current_impact row; each null when its read failed */
    currentImpact?: { seasonRows: PlayerImpactRow[] | null; current: CurrentImpactRow[] | null };
    /** BB-G14, only with 'bball-game-set' on: the `?games=` set his game-set line shows (no extra read) */
    gameSet?: BbGameSet;
    /** BB-G50, only with 'bball-game-logs' on and his per-game rows read: the log's reads; null when the box read failed */
    gameLog?: PlayerLogReads | null;
    /** 'bball-inside-the-game', NBA from 2024-25 / WNBA from 2025 only: his nba.com rows, each table null when its read failed */
    itg?: PlayerItg;
}

/** BB-G19's rows, each null when its read failed. */
export interface PlayerPlayTypes {
    synergy: SynergyRow[] | null;
    hustle: HustleRow[] | null;
    /** absent before 2017-18, the matchup tables' first season */
    rollup?: MatchupRollupRow[] | null;
    matchups?: MatchupRow[] | null;
}

export type BasketballPlayerPrep = { notFound: true } | { unavailable: true } | BasketballPlayerParams;

export async function prepareBasketballPlayer(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballPlayerPrep> {
    Astro.locals.league = league;
    const id = Astro.params.id ?? '';
    if (!/^\d{1,10}$/.test(id)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const personId = Number(id);
    const resolved = resolveBasketballSeason(Astro, league);
    const { season } = resolved;

    const coverageP = readCoverageNote(league, season);
    const viewsOn = shotViewsOn(Astro); // ACC-2026-0531: his shots are read with their clock, for the garbage-time filter
    const reads = await Promise.allSettled([
        retrieveSeasonPlayerRows(season, league),
        retrieveLeagueContextRows(season, league),
        retrievePlayerShots(season, personId, league, ...(viewsOn ? [true] : [])),
        retrievePlayerGameRows(season, personId, league),
        retrievePlayerSeasons(personId, league),
    ]);
    const [playersR, contextR, shotsR, gamesR, seasonsR] = reads;
    for (const [name, r] of [['season players', playersR], ['league context', contextR], ['shots', shotsR]] as const) {
        if (r.status === 'rejected') {
            console.error(`ERROR while loading ${name} for player ${personId}, ${season}: ${r.reason}`);
            uncacheable(Astro);
            return { unavailable: true };
        }
    }
    if (playersR.status !== 'fulfilled' || contextR.status !== 'fulfilled' || shotsR.status !== 'fulfilled') return { unavailable: true };

    const rows = playersR.value;
    const players = playerSeasonsFromRows(rows);
    const player = players.find((p) => p.person_id === personId);
    if (!player) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a past season of a handful of shots is a thin page: noindex, and the player sitemap leaves it out (same rows, same rule)
    if (isThinPlayerSeason(seasonFga(rows).get(String(personId)) ?? 0, season, resolved.current)) setNoindex(Astro);
    const shots = shotsFromRows(shotsR.value);
    const context = leagueContextFromRows(contextR.value, viewsOn);
    const court = courtFor(league, season);
    const placeholder = placeholderFor(league, season); // R22: null after `through` and for the NBA
    const line = shootingLine(shots);
    const roster = playerSeasonsFromRows(rows, player.team_id);
    const i = roster.findIndex((p) => p.person_id === personId);

    let degraded = false;
    let games = null;
    if (gamesR.status === 'fulfilled') {
        games = playerGamesFromRows(gamesR.value);
        if (games === null) console.warn(`[player ${personId}] per-game views unavailable: a game has no log row`);
        else {
            // blazing's playerGames throws when a shot's game has no log row (the two reads are cached apart).
            const logged = new Set(games.map((g) => g.game_id));
            const missing = shots.find((s) => !logged.has(s.game_id));
            if (missing) {
                games = null;
                degraded = true; // the two reads disagree mid-rebuild: don't hold the page without its per-game views
                console.warn(`[player ${personId}] per-game views unavailable: game ${missing.game_id} has shots but no log row`);
            }
        }
    } else {
        degraded = true;
        console.error(`player ${personId}: the games read failed: ${gamesR.reason}`);
    }
    let hisSeasons = [season];
    if (seasonsR.status === 'fulfilled') hisSeasons = seasonsR.value.length ? seasonsR.value : [season];
    else {
        degraded = true;
        console.error(`player ${personId}: the seasons read failed: ${seasonsR.reason}`);
    }

    // ACC-2026-0531: decorative too; the teams he shot for are on the rows of a timed read (none in college)
    const viewsP = viewsOn ? readShotViews(Astro, league, season, shotsR.value, shots, [...new Set(shotsR.value.flatMap((r) => (r.team_id == null ? [] : [Number(r.team_id)])))],
        gamesR.status === 'fulfilled' ? Promise.resolve(gamesR.value) : Promise.reject(gamesR.reason)) : undefined;

    // BB-G6: the same rule as BB-G15's below, started first so the two reads run together
    // college reads through ncaa_player_crosswalk (BB-D37); utils/playerImpact.ts COLLEGE_IMPACT is its kill switch
    // BPM is the free headline number (owner 2026-12-07, NM-0272): with the flag live but Plus-gated, the panel shows BPM only
    const impactBpmOnly = !isFeatureEnabled('bball-impact', Astro.locals);
    const impactP = isFlagLive('bball-impact', Astro.locals) && impactShown(isNcaaDashboards(league)) ? readPlayerImpact(league, season, personId, impactBpmOnly) : undefined;
    // BB-G7: the same rule, all four leagues; college maps its stats.ncaa.org ids through ncaa_player_crosswalk (BB-D37)
    const onOffP = isFeatureEnabled('bball-player-on-off', Astro.locals) ? readPlayerOnOff(league, season, personId, player.team_id, rows) : undefined;
    // BB-G17: the same rule; the WNBA's (NM-0406) also needs its own flag
    const stylesOn = isFeatureEnabled('bball-play-styles', Astro.locals) && PLAYER_PLAY_STYLE_LEAGUES.includes(league)
        && (league !== 'wnba' || isFeatureEnabled('wnba-play-styles', Astro.locals));
    const stylesP = stylesOn ? readPlayerPlayStyles(league, season, personId) : undefined;
    // ACC-2026-0502, 0503, 0464: the same rule; the matchup table and the full lists are Plus's once it launches
    const plusOpen = !isPlusLaunched(Astro.locals) || hasPlusView(Astro.locals);
    // RAPM is Plus's wherever it shows, so its parts follow 'bball-impact'
    const factorsP = isFeatureEnabled('bball-impact-factors', Astro.locals) && isFeatureEnabled('bball-impact', Astro.locals) && PRO_LEAGUES.includes(league)
        ? readDecorative('RAPM parts', league, season, personId, retrieveImpactFactors) : undefined;
    const rolesOn = isFeatureEnabled('bball-player-roles', Astro.locals) && isFeatureEnabled('bball-play-styles', Astro.locals) && PLAYER_PLAY_STYLE_LEAGUES.includes(league) && (league !== 'wnba' || isFeatureEnabled('wnba-play-styles', Astro.locals));
    const rolesP = rolesOn ? readDecorative('role history', league, season, personId, async (lg, _s, id) => roleHistory(await retrievePlayStyleHistory(lg, id), lg !== 'nba')) : undefined;
    const guardedP = rolesOn && league === 'nba' && season >= MATCHUPS_FROM && plusOpen ? readDecorative('matchups', league, season, personId, async (_lg, s, id) => {
        const r = await retrieveGuarded(s, id);
        return guardedTable(r.matchups, r.styles, r.advanced) ?? ('none' as const);
    }) : undefined;
    const choice = plusOpen ? parseSimilar(Astro.url.searchParams) : { every: false, sameAge: false };
    const similarP = isFeatureEnabled('bball-similar-players', Astro.locals) && PRO_LEAGUES.includes(league) ? readDecorative('similar players', league, season, personId, async (lg, s, id) => {
        return similarPlayers(id, s, await retrieveSimilarPool(lg, choice.every ? null : s), choice.sameAge) ?? ('none' as const);
    }) : undefined;
    // BB-G27: the same rule again, its reads started with BB-G6's
    const withWar = isFeatureEnabled('bball-war', Astro.locals);
    const warP = withWar ? readDecorative('WAR', league, season, personId, retrievePlayerWar) : undefined;
    const epvP = withWar && hasEpv(league, season) ? readDecorative('EPV', league, season, personId, retrievePlayerEpv) : undefined;
    // BB-G19: the same rule again, NBA only, its reads started with BB-G6's
    const playTypesP = isFeatureEnabled('bball-play-types', Astro.locals) && hasPlayTypes(league, season) ? readPlayTypes(league, season, personId) : undefined;
    // BB-G54: every season of the league's range, one cached read per player whichever season page asked; college has no
    // impact columns (BB-D16, as BB-G6)
    const withCareer = isFeatureEnabled('bball-career', Astro.locals);
    const [first, last] = [resolved.seasons[0] ?? season, resolved.seasons[resolved.seasons.length - 1] ?? season];
    const careerWarP = withCareer ? readDecorative('career WAR', league, season, personId, (lg, _s, id) => retrievePlayerWarCareer(lg, first, last, id)) : undefined;
    const careerImpactP = withCareer && (league === 'nba' || league === 'wnba')
        ? readDecorative('career impact', league, season, personId, (_lg, _s, id) => retrievePlayerImpactCareer(league, first, last, id)) : undefined;
    const placesP = isFeatureEnabled('bball-player-ranks', Astro.locals) && PRO_LEAGUES.includes(league)
        ? readDecorative('league places', league, season, personId, async (lg, _s, id) => leagueRanks(await retrieveLeagueRanks(lg, id), boardDepth(lg)) ?? ('none' as const)) : undefined;
    const collegePlacesP = isFeatureEnabled('bball-college-ranks', Astro.locals) && isNcaaDashboards(league)
        ? readDecorative('national and conference places', league, season, personId, async (lg, _s, id) => collegeRanks(await retrieveCollegeRanks(lg, id)) ?? ('none' as const)) : undefined;
    // BB-G51: the same rule; college reads his ESPN team's rows and picks his by his crosswalk id (utils/shotProfile.ts collegePlayerRows);
    // his season FTM is read with them
    const zonesP = isFeatureEnabled('bball-shot-profile', Astro.locals) ? readShotZones(league, season, personId, player.team_id) : undefined;
    // BB-G56: the season rating rides on BB-G6's player_impact read (shared when that flag is on too); current_impact is one row
    const withCurrent = hasCurrentImpact(league, season) && isFeatureEnabled(currentImpactFlag(league), Astro.locals);
    // defensive (NM-0281): a BPM-only read skips college RAPM, so it is never the season rating; unreachable today, both flags are Plus-gated together
    const seasonImpactP = withCurrent ? (!impactBpmOnly && impactP) || readPlayerImpact(league, season, personId) : undefined;
    const currentP = withCurrent ? readDecorative('current impact', league, season, personId, retrieveCurrentImpact) : undefined;
    // Inside the Game: the same rule; each table settles on its own (resources/insideTheGame.ts), a season without any spends no read
    const itgP = isFeatureEnabled('bball-inside-the-game', Astro.locals) && playerTables(league, season).length > 0 ? retrievePlayerItg(league, season, personId) : undefined;
    // BB-G15: read only once the page will render; decorative, so a failed read keeps the page and turns caching off
    const poe = isFeatureEnabled('bball-poe', Astro.locals) ? { poe: await readPlayerPoe(league, season, personId) } : {};
    if (poe.poe === null) degraded = true;
    const impact = impactP ? { impact: await impactP } : {};
    if (impact.impact === null) degraded = true;
    const onOff = onOffP ? { onOff: await onOffP } : {};
    if (onOff.onOff?.teams === null) degraded = true;
    const playStyles = stylesP ? { playStyles: await stylesP } : {};
    if (playStyles.playStyles === null) degraded = true;
    const roles = { ...(factorsP ? { factors: await factorsP } : {}), ...(rolesP ? { roles: await rolesP } : {}), ...(guardedP ? { guarded: await guardedP } : {}), ...(similarP ? { similar: { lists: await similarP, all: plusOpen, choice } } : {}) };
    if (roles.factors === null || roles.roles === null || roles.guarded === null || roles.similar?.lists === null) degraded = true;
    const war = warP ? { war: await warP } : {};
    const epv = epvP ? { epv: await epvP } : {};
    if (war.war === null || epv.epv === null) degraded = true;
    const playTypes = playTypesP ? { playTypes: await playTypesP } : {};
    if (playTypes.playTypes && Object.values(playTypes.playTypes).includes(null)) degraded = true;
    const career = careerWarP ? { career: { war: await careerWarP, ...(careerImpactP ? { impact: await careerImpactP } : {}) } } : {};
    if (career.career && (career.career.war === null || career.career.impact === null)) degraded = true;
    const places = { ...(placesP ? { leaguePlaces: await placesP } : {}), ...(collegePlacesP ? { collegePlaces: await collegePlacesP } : {}) };
    if (places.leaguePlaces === null || places.collegePlaces === null) degraded = true;
    const zr = zonesP ? await zonesP : undefined;
    const zones = zonesP ? { zones: zr?.rows ?? null, zonesFt: zr?.ft ?? null } : {};
    if (zones.zones === null) degraded = true;
    const currentImpact = seasonImpactP && currentP ? { currentImpact: { seasonRows: await seasonImpactP, current: await currentP } } : {};
    if (currentImpact.currentImpact && (currentImpact.currentImpact.seasonRows === null || currentImpact.currentImpact.current === null)) degraded = true;
    const itg = itgP ? { itg: await itgP } : {};
    if (itg.itg && Object.values(itg.itg).includes(null)) degraded = true;
    // BB-G50: read only once the page will render and his games are known (the log's rows); off, nothing is read
    let gameLog: PlayerLogReads | null | undefined;
    if (games && isFeatureEnabled('bball-game-logs', Astro.locals)) {
        try {
            // POE and EPV added are Plus's numbers: without them the log has neither column
            gameLog = await retrievePlayerGameLog(league, season, personId, { poe: isFeatureEnabled('bball-poe', Astro.locals), epv: isFeatureEnabled('bball-epv', Astro.locals) });
            if (gameLog.degraded) degraded = true;
        } catch (e) {
            gameLog = null;
            degraded = true;
            console.error(`player ${personId}: the game log read failed: ${e}`);
        }
    }

    const views = await viewsP;
    if (views?.failed) degraded = true;

    // seasonFgPct (line) still counts every shot: D29 "counted"
    const n = placeholderSplit(shots, placeholder).unlocated;
    const min = rankMins(league, season);
    if (degraded) uncacheable(Astro);
    else setCache(Astro, playerCache(league));
    // read only once the page will render (a 404 or 503 never spends it), alongside the coverage note
    const situationsOn = isFeatureEnabled('bball-situational', Astro.locals);
    const [coverage, situations] = await Promise.all([coverageP, situationsOn ? readPlayerSituations(Astro, league, season, personId, player.team_id) : undefined]);
    if (coverage === undefined || situations?.rows === null) uncacheable(Astro);
    return {
        ...resolved,
        player,
        line,
        teams: teamsOfPlayer(rows, personId),
        headshot: headshotsFromRows(rows).get(personId) ?? null,
        prev: i > 0 ? roster[i - 1] : null,
        next: i >= 0 && i < roster.length - 1 ? roster[i + 1] : null,
        explorer: { shots: views?.shots ?? shots, games, league: views ? packLeague(context) : context, seasonFgPct: line.fgPct, ...(court === COURT ? {} : { court }), ...(placeholder ? { placeholder } : {}), ...(views ? { views: views.setup } : {}) },
        ranks: rankSummaries(players, personId, 5, min),
        min,
        hisSeasons,
        ...(n > 0 ? { unlocated: { count: n, total: shots.length } } : {}),
        ...(isNcaaDashboards(league) ? { coverage: coverage ?? null } : {}),
        ...(situationsOn ? { situations } : {}),
        ...poe,
        ...impact,
        ...(impactP && impactBpmOnly ? { impactBpmOnly: true as const } : {}),
        ...onOff,
        ...playStyles,
        ...roles,
        ...war,
        ...epv,
        ...playTypes,
        ...career,
        ...places,
        ...zones,
        ...currentImpact,
        ...itg,
        // off: ?games= is never read and the params are BB-G5's
        ...(isFeatureEnabled('bball-game-set', Astro.locals) ? { gameSet: bbGameSetOf(Astro.url.searchParams.get('games')) } : {}),
        ...(gameLog !== undefined ? { gameLog } : {}),
    };
}

/** The player page's Situations section (BB-G25): ?situation= and his split rows with his team; `rows` null when a read failed (decorative). */
async function readPlayerSituations(Astro: AstroGlobal, league: BasketballLeague, season: number, personId: number, teamId: number): Promise<PlayerSituationsTab> {
    const options = situationsFor(league, season);
    const situation = parseSituation(Astro.url.searchParams.get('situation'), options);
    try {
        return { situation, options, rows: await retrievePlayerSituational(league, season, personId, teamId) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} situational splits for player ${personId}: ${e}, ${e?.stack}`);
        return { situation, options, rows: null };
    }
}

/** BB-G17's read (the page's person id: stats.nba.com's for the NBA, ESPN's in college) as chips; null when it failed. */
async function readPlayerPlayStyles(league: BasketballLeague, season: number, personId: number): Promise<PlayStyleChip[] | null> {
    try {
        return playerPlayStyles(await retrievePlayerPlayStyle(league, season, personId), league !== 'nba');
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} play styles for player ${personId}: ${e}, ${e?.stack}`);
        return null;
    }
}

/**
 * BB-G51's read: the pros' rows by his stats id; college's his team's rows narrowed to him by his season's stats.ncaa.org
 * id from ncaa_player_crosswalk (no pair, no row); and his season FGM and FTM (the split's free throws, Q13). Null when a
 * read failed, the crosswalk's and the season stats' included: the panel says it is unavailable, never a guess.
 */
async function readShotZones(league: BasketballLeague, season: number, personId: number, teamId: number): Promise<{ rows: ShotZoneRow[]; ft: SeasonFt | null } | null> {
    try {
        const ftP = retrieveSeasonFt(league, season, personId);
        if (!isNcaaDashboards(league)) {
            const [rows, ft] = await Promise.all([retrievePlayerShotZones(league, season, personId), ftP]);
            return { rows, ft };
        }
        const [rows, ncaaId, ft] = await Promise.all([retrieveTeamPlayerShotZones(league, season, teamId), retrieveNcaaPlayerId(league, season, personId), ftP]);
        return { rows: collegePlayerRows(rows, ncaaId), ft };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} shot zones for player ${personId}: ${e}, ${e?.stack}`);
        return null;
    }
}

/** BB-G6's read (the same person id as readPlayerPoe's); null when it failed. */
export async function readPlayerImpact(league: BasketballLeague, season: number, personId: number, bpmOnly = false): Promise<PlayerImpactRow[] | null> {
    try {
        return await retrievePlayerImpact(league, season, personId, bpmOnly);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} impact for player ${personId}: ${e}, ${e?.stack}`);
        return null;
    }
}

/** BB-G7's reads, his top partners and the names and tricodes from the page's season rows; `teams` null when a read failed. */
async function readPlayerOnOff(league: BasketballLeague, season: number, personId: number, teamId: number, rows: SeasonPlayerRow[]): Promise<PlayerOnOff> {
    const names = new Map(rows.map((r) => [String(r.person_id), r.player_name]));
    const tricodes = new Map(rows.map((r) => [String(r.team_id), r.team_tricode]));
    try {
        const { teams, pairs, playerId, toEspn } = await retrievePlayerOnOff(league, season, personId, teamId);
        const partners = playerId === null ? [] : topPartners(pairs, playerId);
        // college: each teammate's stats.ncaa.org id as the page's ESPN id (names, links)
        return { teams, partners: toEspn ? espnPartners(partners, toEspn) : partners, names, tricodes, ...(playerId === null ? { unmatched: true as const } : {}) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} on/off for player ${personId}: ${e}, ${e?.stack}`);
        return { teams: null, partners: [], names, tricodes };
    }
}

/** BB-G27's reads (the season tables' person id, as readPlayerPoe's); null when the read failed. */
export async function readDecorative<T>(what: string, league: BasketballLeague, season: number, personId: number,
    read: (league: BasketballLeague, season: number, personId: number) => Promise<T>): Promise<T | null> {
    try {
        return await read(league, season, personId);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} ${what} for player ${personId}: ${e}, ${e?.stack}`);
        return null;
    }
}

/** BB-G19's reads, together; each its own null on failure, so one outage keeps the other lines. */
async function readPlayTypes(league: BasketballLeague, season: number, personId: number): Promise<PlayerPlayTypes> {
    const one = <T>(what: string, read: (season: number, personId: number) => Promise<T[]>) =>
        readDecorative(what, league, season, personId, (_l, s, p) => read(s, p));
    if (!hasMatchups(league, season)) {
        const [synergy, hustle] = await Promise.all([one('play types', retrievePlayerSynergy), one('hustle', retrievePlayerHustle)]);
        return { synergy, hustle };
    }
    const [synergy, hustle, rollup, matchups] = await Promise.all([
        one('play types', retrievePlayerSynergy), one('hustle', retrievePlayerHustle),
        one('matchup rollup', retrievePlayerMatchupRollup), one('matchups', retrievePlayerTopMatchups),
    ]);
    return { synergy, hustle, rollup, matchups };
}

/** BB-G15's read (the season tables' person id: stats.nba.com's for the NBA/WNBA, ESPN's in college); null when it failed. */
async function readPlayerPoe(league: BasketballLeague, season: number, personId: number): Promise<ShotQualityRow[] | null> {
    try {
        return await retrievePlayerShotQuality(league, season, personId);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} shot quality for player ${personId}: ${e}, ${e?.stack}`);
        return null;
    }
}
