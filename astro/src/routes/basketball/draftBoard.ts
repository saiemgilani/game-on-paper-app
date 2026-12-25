/**
 * Page-side step of /<mbb|wbb>/draft ('bball-draft-board', ACC-2026-0465). ?season= is the draft's year and ?view= the tab: the class with
 * its college ratings, `board` (the reader's own order, kept in their browser) and `seasons` (each pick's college seasons, a Plus page
 * once Plus launches: utils/plus.ts). A bare page is the last draft held; a bare board is the next one when it is still to come.
 * The numbers are utils/draftBoard.ts. Both reads are the page: either failing is the 503.
 */
import type { AstroGlobal } from 'astro';
import { retrieveDrafts, retrievePlayerValues } from '../../resources/draftBoard';
import { DRAFT_FIRST_YEAR, draftClass, draftHeld, draftPool, HISTORY_BACK, LAST_SEASON_BACK, RATINGS_FIRST_SEASON, seasonsByPlayer, type DraftLeague, type DraftPick, type ValueRow } from '../../utils/draftBoard';
import { isFeatureEnabled } from '../../utils/features';
import { LEAGUES, leaguePath } from '../../utils/league';
import { seasonCache, setCache, uncacheable } from './cache';

const DRAFT_VIEWS = ['class', 'board', 'seasons'] as const;
export type DraftView = (typeof DRAFT_VIEWS)[number];

export interface DraftParams {
    league: DraftLeague;
    view: DraftView;
    year: number;
    /** the drafts held, newest first */
    years: number[];
    /** the draft still to come or under way, once its college season has begun */
    next: number | null;
    /** the college season under way or last finished */
    current: number;
    missingRatings: number[];
    picks: DraftPick[];
    /** a board for the next draft: the players its search covers */
    pool: ValueRow[];
    /** `seasons` view: each pick's college seasons by player id */
    history: Map<string, ValueRow[]>;
}
export type DraftPrep = { notFound: true } | { unavailable: true } | DraftParams;

export const draftHref = (league: DraftLeague, p: { year?: number; view?: DraftView } = {}) => {
    const q = new URLSearchParams({ ...(p.view && p.view !== 'class' ? { view: p.view } : {}), ...(p.year ? { season: String(p.year) } : {}) }).toString();
    return leaguePath(league, `/draft${q ? `?${q}` : ''}`);
};

export async function prepareDraft(Astro: AstroGlobal, league: DraftLeague): Promise<DraftPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-draft-board', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const q = Astro.url.searchParams;
    const view = DRAFT_VIEWS.find((v) => v === q.get('view')) ?? 'class';
    const current = LEAGUES[league].seasons.at(-1)!, first = DRAFT_FIRST_YEAR[league];
    const asked = /^\d{4}$/.test(q.get('season') ?? '') ? Number(q.get('season')) : NaN;
    try {
        const recent = await retrieveDrafts(league, current - 1, current);
        const next = draftHeld(recent, current) ? null : current;
        const years = Array.from({ length: (next ? current - 1 : current) - first + 1 }, (_, i) => (next ? current - 1 : current) - i);
        const listed = years.includes(asked) || (view === 'board' && asked === next);
        const year = listed ? asked : view === 'board' && next ? next : years[0];
        const span = (back: number) => Array.from({ length: back + 1 }, (_, i) => year - i).filter((s) => s >= RATINGS_FIRST_SEASON[league]);
        const upcoming = year === next;
        const seasons = upcoming ? [year] : span(view === 'seasons' ? HISTORY_BACK : LAST_SEASON_BACK);
        const [draft, pages] = await Promise.all([
            upcoming || year >= current - 1 ? recent : retrieveDrafts(league, year, year),
            Promise.all(seasons.map((s) => retrievePlayerValues(league, s, s < current))),
        ]);
        // A gap can make an older row look like the last season. Keep picks and only the uninterrupted newer seasons.
        const missingRatings = seasons.filter((_, i) => !pages[i].length);
        const rows = (missingRatings.length ? pages.slice(0, seasons.indexOf(missingRatings[0])) : pages).flat();
        const picks = upcoming ? [] : draftClass(league, year, draft, rows);
        const pool = upcoming ? draftPool(rows, year) : [];
        // a class with no picks or no ratings is a table being loaded
        if (!missingRatings.length && (upcoming ? pool.length : picks.some((p) => p.last))) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return { league, view, year, years, next, current, missingRatings, picks, pool, history: view === 'seasons' ? seasonsByPlayer(rows) : new Map() };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} draft page (${Astro.url.search}): ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
