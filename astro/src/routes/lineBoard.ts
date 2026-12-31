/**
 * Page-side step of the two betting-line pages: our lines beside the market's (/lines, 'cfb-line-board') and records against the spread
 * (/against-the-spread, 'cfb-betting-record'). The view from the URL, the reads and the cache policy run in the page frontmatter while the
 * response headers are open. A read that failed is `null` in the props: the page keeps its controls, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveBetTables, retrieveLineTables } from '../resources/lineBoard';
import { BET_FIRST_SEASON, BET_SORTS, BET_VIEWS, COACH_MIN_GAMES, betRows, betSides, betSituations, sortBets, type BetRow, type BetSort, type BetView, type SituationRow } from '../utils/bettingRecord';
import { LINES_FIRST_SEASON, lineBoard, type LineBoard, type LineWeek } from '../utils/lineBoard';
import { failed, held, seasonOf, shownWeek } from './programBoards';

export interface LinesProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: the season has no lines yet */
    board: LineBoard | null | undefined;
    /** the week the URL picks, else the one being played */
    week: LineWeek | null;
}
export async function prepareLines(Astro: AstroGlobal): Promise<LinesProps> {
    const view = seasonOf(Astro, LINES_FIRST_SEASON);
    try {
        const read = await retrieveLineTables(view.season);
        const board = held(Astro, read && lineBoard(read));
        if (!board) return { ...view, board, week: null };
        return { ...view, board, week: shownWeek(board.weeks, board.current, Astro.url.searchParams.get('week'), false).week };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} lines`, e), week: null };
    }
}

export interface BetsProps {
    /** null: every season with a line */
    season: number | null; seasons: number[];
    view: BetView; sort: BetSort; ascending: boolean;
    conference: string | null; conferences: string[];
    /** null: the read failed. undefined: the season has no finished game with a line yet */
    board: { rows: BetRow[]; situations: SituationRow[]; games: number } | null | undefined;
}
export async function prepareBets(Astro: AstroGlobal): Promise<BetsProps> {
    const q = Astro.url.searchParams, own = seasonOf(Astro, BET_FIRST_SEASON), season = q.get('season') === 'all' ? null : own.season;
    const view = {
        season, seasons: own.seasons, view: BET_VIEWS.find((v) => v === q.get('by')) ?? ('team' as const),
        sort: BET_SORTS.find((s) => s === q.get('sort')) ?? ('covered' as const), ascending: q.get('dir') === 'asc',
    };
    const none = { ...view, conference: null, conferences: [] };
    try {
        const read = await retrieveBetTables(season, view.view === 'coach');
        const sides = read ? betSides(read.games, read.schedule, read.stints) : [];
        const board = held(Astro, sides.length ? { rows: view.view === 'situation' ? [] : betRows(sides, view.view, view.view === 'coach' && season === null ? COACH_MIN_GAMES : 1), situations: view.view === 'situation' ? betSituations(sides) : [], games: sides.length / 2 } : null);
        if (!board) return { ...none, board };
        const conferences = [...new Set(board.rows.flatMap((r) => r.conference ?? []))].sort(), conference = conferences.find((c) => c === q.get('conference')) ?? null;
        const rows = sortBets(board.rows, view.sort, view.ascending).filter((r) => !conference || r.conference === conference);
        return { ...view, conference, conferences, board: { ...board, rows } };
    } catch (e) {
        return { ...none, board: failed(Astro, `the ${season ?? 'all-season'} records against the spread`, e) };
    }
}
