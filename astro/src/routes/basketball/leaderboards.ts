// src/routes/basketball/leaderboards.ts
/**
 * Page-side step of /<league>/leaderboards (BB-G8, behind 'bball-leaderboards-v2' inside the league's flag): the URL's
 * controls (utils/leaderboards.ts parseControls), the board's one read, then the qualified filter and the order. A failed
 * read is the page's "unavailable" line and is never cached; an empty season is not cached either. The template is
 * components/routes/BasketballLeaderboardsRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { BOARD_CAP, CLASS_CAP, retrieveBoard, type BoardRow } from '../../resources/leaderboards';
import { retrieveClassIds } from '../../resources/playerClass';
import { inClass, parseClass, type PlayerClass } from '../../utils/classFilter';
import { boardsFor, boardSpec, hasPercentiles, isQualified, parseControls, sortRows, type Board, type BoardSpec, type Controls } from '../../utils/leaderboards';
import { isFeatureEnabled, hasPlusView, isFlagLive, isPlusLaunched } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { seasonCache, setCache, uncacheable } from './cache';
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
    // Season vs Current view and the college board (RAPM alone) are Plus pages the middleware sends to the Plus card
    const bpmOnly = isPlusLaunched(Astro.locals) && !hasPlusView(Astro.locals);
    const wnbaCurrent = isFeatureEnabled('wnba-current-impact', Astro.locals);
    const asked = parseControls(sp, league, () => true, war, undefined, bpmOnly, wnbaCurrent);
    // ACC-2026-0118: college only; the Impact board is keyed by stats.ncaa.org ids, the WAR and POE boards by ESPN's
    const classOffered = (league === 'mbb' || league === 'wbb') && CLASS_ID_COL[asked.board] !== undefined && isFeatureEnabled('leaderboard-class-filter', Astro.locals);
    const playerClass = classOffered ? parseClass(sp) : undefined;
    const cap = playerClass ? CLASS_CAP : BOARD_CAP;
    let rows: BoardRow[] | null = null;
    let names = new Map<string, string>();
    let asOf: string | null | undefined;
    let currentFailed: true | undefined;
    // the rows the board read, before a class filter: its "no rows yet" line, the cap, and which bases and views have
    // percentiles (a class with no rows does not make the producer's percentiles disappear)
    let pool: BoardRow[] | null = null;
    // the season has no class listing (an empty roster or crosswalk read): the board says so, not "no freshman qualifies"
    let classMissing = false;
    try {
        const [read, ids] = await Promise.all([
            retrieveBoard(league, season, asked.board, asked.group, asked.unit, asked.impact, cap),
            playerClass ? retrieveClassIds(league, season, playerClass, asked.board === 'impact') : undefined,
        ]);
        ({ rows, names, asOf, currentFailed } = read);
        pool = rows;
        if (ids) {
            classMissing = ids.size === 0;
            rows = rows.filter(inClass(ids, CLASS_ID_COL[asked.board]!));
        }
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${asked.board} board for ${season}: ${e}, ${e?.stack}`);
    }
    const all = rows ?? [];
    // a failed read keeps every basis: the page says the board is unavailable, not that a basis is
    const read = pool ?? [];
    const controls = parseControls(sp, league, (spec, basis) => hasPercentiles(read, spec, basis), war, pool ?? undefined, bpmOnly, wnbaCurrent);
    const spec = boardSpec(controls.board, league, controls.group, controls.impact, bpmOnly);
    const sortCol = spec.cols.find((c) => c.key === controls.sort)!;
    const kept = controls.qualified ? all.filter((r) => isQualified(r, spec, league)) : all;
    if (rows && rows.length > 0 && !currentFailed) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    return {
        league, season, seasons, current, controls, spec,
        rows: rows ? sortRows(kept, sortCol, controls.basis, controls.view) : null,
        read: read.length,
        capped: controls.board !== 'teams' && read.length >= cap,
        pctAvailable: hasPercentiles(read, spec, controls.basis),
        names,
        boards: boardsFor(isFlagLive('bball-war-boards', Astro.locals)),
        ...(bpmOnly ? { bpmOnly: true as const } : {}),
        ...(asOf !== undefined ? { asOf } : {}),
        ...(currentFailed ? { currentFailed } : {}),
        ...(classOffered ? { classOffered: true as const } : {}),
        ...(playerClass ? { playerClass, cap } : {}),
        ...(classMissing ? { classMissing: true as const } : {}),
    };
}
