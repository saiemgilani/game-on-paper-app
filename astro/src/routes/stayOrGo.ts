/**
 * Page-side step of /stay-or-go ('cfb-stay-or-go'), run in the page frontmatter while the response headers are open. A failed read is a
 * null board: the page says so, answers 503 and is never cached. The reader's picks and offer never reach the server, so one page serves all.
 */
import type { AstroGlobal } from 'astro';
import { retrieveStayOrGo } from '../resources/stayOrGo';
import { METRIC_YEAR } from '../utils/constants';
import { playerSectionLocked } from '../utils/plus';
import { outcomeDrafts, outcomes, payScale, type StayBoard } from '../utils/stayOrGo';
import { setCache, uncacheable } from './basketball/cache';

const HOUR = 60 * 60;

export interface StayProps { /** null: a read failed. undefined: the class has not signed yet */ board: StayBoard | null | undefined; /** a reader without Plus once it launched: what the first picks pay, without the calculator and the careers */ locked: boolean }

export async function prepareStayOrGo(Astro: AstroGlobal): Promise<StayProps> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals);
    try {
        const rows = await retrieveStayOrGo(METRIC_YEAR);
        const pay = payScale(rows.rookies, METRIC_YEAR);
        const odds = outcomes(rows.drafted, rows.deals);
        if (!pay || !odds.length) { uncacheable(Astro); return { locked, board: undefined }; }
        setCache(Astro, { maxAge: 12 * HOUR, swr: 12 * HOUR, tags: ['season'] });
        return { locked, board: { draft: METRIC_YEAR, drafts: outcomeDrafts(METRIC_YEAR), pay, outcomes: odds } };
    } catch (err) {
        console.error(`ERROR while reading rookie contracts: ${err}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { locked, board: null };
    }
}
