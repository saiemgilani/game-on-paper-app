// src/routes/basketball/leaderboards.ts
/**
 * Page-side step of /<league>/leaderboards (BB-G8, behind 'bball-leaderboards-v2' inside the league's flag): the URL's
 * controls (utils/leaderboards.ts parseControls), the board's one read, then the qualified filter and the order. A failed
 * read is the page's "unavailable" line and is never cached; an empty season is not cached either. The template is
 * components/routes/BasketballLeaderboardsRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { conferenceTeamIds, isSeasonMember, scatterConferenceOptions, type ConferenceOption } from '../../basketball/dashboards';
import { BOARD_CAP, CLASS_CAP, retrieveBoard, retrieveNcaaPlayerTeams, type BoardRow } from '../../resources/leaderboards';
import { retrieveConferenceRows } from '../../resources/nbaShots';
import { hasFours } from '../../resources/lineups';
import { retrieveClassIds } from '../../resources/playerClass';
import { inClass, parseClass, type PlayerClass } from '../../utils/classFilter';
import { boardsFor, boardSpec, hasPercentiles, isQualified, parseControls, rankedSpec, sortRows, SUM_COL, SUM_KEY, withSum, type Board, type BoardSpec, type Controls } from '../../utils/leaderboards';
import { isFeatureEnabled, isFlagLive, isPlusClosed } from '../../utils/features';
import { isPlusPageWithheld } from '../../utils/plus';
import { leaguePath, type BasketballLeague } from '../../utils/league';
import { sumOfFive, type FiveRatings } from '../../utils/lineupSum';
import { seasonCache, setCache, uncacheable } from './cache';
import { readLineupSum } from './lineupSum';
import { resolveBasketballSeason } from './season';

export interface LeaderboardsParams {
    league: BasketballLeague;
    season: number;
    seasons: number[];
    current: number;
    controls: Controls;
    spec: BoardSpec;
    /** the rows shown, in order; null when the read failed */
    rows: BoardRow[] | null;
    /** every row read, before the class, conference and qualified filters: what a rank's ties are read from; null when the read failed */
    pool: BoardRow[] | null;
    /** rows read, before the class and qualified filters */
    read: number;
    /** the read hit BOARD_CAP: the caption says the board is the most-used rows */
    capped: boolean;
    pctAvailable: boolean;
    names: Map<string, string>;
    /** the boards the select offers: BB-G27's two join BB-G8's three with 'bball-war-boards' on (before its Plus gate: the
     *  select lists the Plus boards to everyone, marked, as the Header's menu does) */
    boards: Board[];
    /** a viewer without Plus once 'gop-plus' launched: the pros' impact board is BPM alone, college starts on the teams board */
    bpmOnly?: true;
    /** Season vs Current: the current_impact rows' date (null: none this season); undefined on the other views */
    asOf?: string | null;
    /** Season vs Current: the current read failed; the page says so and is not cached */
    currentFailed?: true;
    /** ACC-2026-0118 ('leaderboard-class-filter', college player boards): the class select is offered; absent when off */
    classOffered?: true;
    /** the class the board is filtered to */
    playerClass?: PlayerClass;
    /** the rows a class board read (CLASS_CAP); absent on every other board, whose read is BOARD_CAP */
    cap?: number;
    /** the class read came back empty: the season has no class listing yet */
    classMissing?: true;
    /**
     * ACC-2026-0389 ('bball-leaderboards-conference', college): the conference select's options and the slug chosen ('all':
     * every row, the default). Absent with the flag off, or when the season's conference read failed (the page is then not cached).
     */
    conference?: { options: ConferenceOption[]; selected: string };
    /** a conference was asked for but the season's conference read failed: every conference is shown, and the page says so */
    conferenceFailed?: true;
    /** the fives' Players column per 100 possessions ('bball-lineup-sum'): the ratings it adds up; absent: off, not that board, or the read failed */
    ratings?: FiveRatings;
    /** 'bball-lineup-sizes', the lineups board: the season has four-man units */
    fours?: true;
}

/** The college player boards a class filter applies to, and the column holding the id its roster read returns. */
export const CLASS_ID_COL: Partial<Record<string, string>> = { impact: 'player_id', value: 'player_id', poe: 'person_id' };

export async function prepareLeaderboards(Astro: AstroGlobal, league: BasketballLeague): Promise<LeaderboardsParams> {
    Astro.locals.league = league;
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const sp = Astro.url.searchParams;
    // the board, group and unit settle the read; the view needs the rows, so it is resolved again after
    const war = isFeatureEnabled('bball-war-boards', Astro.locals);
    // owner 2026-12-11 (NM-0374): "BPM free, rest Plus". Without Plus once 'gop-plus' launched, impact is BPM alone; the
    // Season vs Current view and the college board (RAPM alone) are Plus pages the middleware sends to the Plus card, or
    // before the launch to the site's 404 (isPlusPageWithheld), so the selects below leave those out
    const bpmOnly = isPlusClosed(Astro.locals);
    const wnbaCurrent = isFeatureEnabled('wnba-current-impact', Astro.locals);
    const fours = sp.get('board') === 'lineups' && isFeatureEnabled('bball-lineup-sizes', Astro.locals) && (await hasFours(league, season));
    if (fours === null) uncacheable(Astro);
    const asked = parseControls(sp, league, () => true, war, undefined, bpmOnly, wnbaCurrent, fours ?? false);
    // ACC-2026-0118: college only; the Impact board is keyed by stats.ncaa.org ids, the WAR and POE boards by ESPN's
    const classOffered = (league === 'mbb' || league === 'wbb') && CLASS_ID_COL[asked.board] !== undefined && isFeatureEnabled('leaderboard-class-filter', Astro.locals);
    const playerClass = classOffered ? parseClass(sp) : undefined;
    // ACC-2026-0389: college boards filter to one conference's teams (the scatter's conference list); every board's rows
    // carry an ESPN team id but the Impact board's, whose players map to theirs through ncaa_player_crosswalk
    const confOffered = (league === 'mbb' || league === 'wbb') && isFeatureEnabled('bball-leaderboards-conference', Astro.locals);
    const confAsked = confOffered ? (sp.get('conference') ?? '') : '';
    const confFiltered = confAsked !== '' && confAsked !== 'all';
    const confP = confOffered ? retrieveConferenceRows(season, league) : undefined;
    confP?.catch(() => {});
    let rows: BoardRow[] | null = null;
    let names = new Map<string, string>();
    let asOf: string | null | undefined;
    let currentFailed: true | undefined;
    // the rows the board read, before a class filter: its "no rows yet" line, the cap, and which bases and views have
    // percentiles (a class with no rows does not make the producer's percentiles disappear)
    let pool: BoardRow[] | null = null;
    // the season has no class listing (an empty roster or crosswalk read): the board says so, not "no freshman qualifies"
    let classMissing = false;
    // the conference select: an unknown slug is every row; a failed conference read drops the select (and the filter)
    let conference: LeaderboardsParams['conference'];
    let confTeams: Set<number> | undefined;
    let confFailed = false;
    let sum: FiveRatings | null | undefined;
    if (confP) {
        try {
            const c = await confP;
            const options = scatterConferenceOptions(c.teams, c.groups, season, league);
            const selected = options.some((o) => o.slug === confAsked) ? confAsked : 'all';
            conference = { options, selected };
            // the season's members only, the rule the conference list itself uses (scatterConferenceOptions)
            if (selected !== 'all') confTeams = new Set([...conferenceTeamIds(c.teams, selected)].filter((id) => isSeasonMember(league, id, season)));
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} conferences for the ${season} leaderboards: ${e}, ${e?.stack}`);
            confFailed = true;
        }
    }
    // a class or a known conference reads up to CLASS_CAP rows, not BOARD_CAP's most-used 500, which would leave out
    // their low-usage players (an unknown slug or a failed conference read filters nothing, so it keeps BOARD_CAP)
    const cap = playerClass || confTeams ? CLASS_CAP : BOARD_CAP;
    try {
        const [read, ids, playerTeams, ratings] = await Promise.all([
            retrieveBoard(league, season, asked.board, asked.group, asked.unit, asked.impact, cap),
            playerClass ? retrieveClassIds(league, season, playerClass, asked.board === 'impact') : undefined,
            confTeams && asked.board === 'impact' ? retrieveNcaaPlayerTeams(league, season) : undefined,
            asked.board === 'lineups' && asked.unit === 5 && asked.basis === 'per100' ? readLineupSum(Astro, league, season) : undefined,
        ]);
        sum = ratings;
        ({ rows, names, asOf, currentFailed } = read);
        if (sum) { const added = sum; rows = rows.map((r) => ({ ...r, [SUM_COL.src as string]: sumOfFive(added, [r.player_1, r.player_2, r.player_3, r.player_4, r.player_5] as (string | number | null)[]) })); }
        pool = rows;
        if (ids) {
            classMissing = ids.size === 0;
            rows = rows.filter(inClass(ids, CLASS_ID_COL[asked.board]!));
        }
        if (confTeams) {
            const teams = confTeams;
            rows = rows.filter((r) => (playerTeams ? (playerTeams.get(String(r.player_id)) ?? []) : [Number(r.team_id)]).some((t) => teams.has(t)));
        }
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${asked.board} board for ${season}: ${e}, ${e?.stack}`);
    }
    const all = rows ?? [];
    // a failed read keeps every basis: the page says the board is unavailable, not that a basis is
    const read = pool ?? [];
    const controls = parseControls(sp, league, (spec, basis) => hasPercentiles(read, spec, basis), war, pool ?? undefined, bpmOnly, wnbaCurrent, fours ?? false);
    const board = rankedSpec(boardSpec(controls.board, league, controls.group, controls.impact, bpmOnly), controls.board, read), summed = sum && controls.view === 'values';
    const spec = summed ? withSum(board) : board;
    if (summed && sp.get('sort') === SUM_KEY) controls.sort = SUM_KEY;
    const sortCol = spec.cols.find((c) => c.key === controls.sort)!;
    const kept = controls.qualified ? all.filter((r) => isQualified(r, spec, league)) : all;
    if (rows && rows.length > 0 && !currentFailed && !confFailed && sum !== null) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    return {
        league, season, seasons, current, controls, spec,
        rows: rows ? sortRows(kept, sortCol, controls.basis, controls.view) : null,
        pool,
        read: read.length,
        capped: controls.board !== 'teams' && read.length >= cap,
        pctAvailable: hasPercentiles(read, spec, controls.basis),
        names,
        boards: boardsFor(isFlagLive('bball-war-boards', Astro.locals)).filter((b) => !isPlusPageWithheld(leaguePath(league, `/leaderboards?board=${b}`), Astro.locals)),
        ...(bpmOnly ? { bpmOnly: true as const } : {}),
        ...(asOf !== undefined ? { asOf } : {}),
        ...(currentFailed ? { currentFailed } : {}),
        ...(classOffered ? { classOffered: true as const } : {}),
        ...(playerClass ? { playerClass } : {}),
        // the read's cap whenever it is not BOARD_CAP (a class or a conference read up to CLASS_CAP rows), for the caption
        ...(cap !== BOARD_CAP ? { cap } : {}),
        ...(classMissing ? { classMissing: true as const } : {}),
        ...(conference ? { conference } : {}),
        ...(summed ? { ratings: sum! } : {}),
        ...(fours ? { fours: true as const } : {}),
        ...(confFailed && confFiltered ? { conferenceFailed: true as const } : {}),
    };
}
