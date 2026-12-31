/**
 * Page-side step of the freshman classes (/recruiting, 'cfb-freshman-classes'): the season, position, state, team and order the URL asks
 * for. A failed read is `null`: the page keeps its season picker, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveFreshmanRows } from '../resources/freshmanClasses';
import { FRESHMAN_FIRST_SEASON, freshmanBoard, freshmanClasses, freshmanPick, type FreshmanBoard, type FreshmanClasses, type FreshmanPick } from '../utils/freshmanClasses';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { failed, held, seasonOf } from './programBoards';

export interface FreshmanProps {
    season: number; seasons: number[];
    /** past the Plus paywall's edge: the largest classes and the season's totals only, without the lists by state and position. The picks of the address are ignored */
    locked: boolean;
    /** null: the read failed. undefined: the season has no rosters yet */
    view: { classes: FreshmanClasses; pick: FreshmanPick; board: FreshmanBoard } | null | undefined;
}
export async function prepareFreshmanClasses(Astro: AstroGlobal): Promise<FreshmanProps> {
    const locked = playerSectionLocked(Astro.locals), when = { ...seasonOf(Astro, FRESHMAN_FIRST_SEASON), locked };
    try {
        const read = await retrieveFreshmanRows(when.season), classes = read && freshmanClasses(read.now, read.last, read.espn, read.teams);
        if (!held(Astro, classes && classes.players.length ? classes : null)) return { ...when, view: undefined };
        const pick = freshmanPick(locked ? new URLSearchParams() : Astro.url.searchParams, classes!.teams), board = freshmanBoard(classes!, pick);
        if (locked) Object.assign(board, { positions: [], byState: new Map(), states: [], teams: board.teams.slice(0, PLUS_TEASER_ROWS) });
        return { ...when, view: { classes: classes!, pick, board } };
    } catch (e) {
        return { ...when, view: failed(Astro, `the ${when.season} freshman classes`, e) };
    }
}
