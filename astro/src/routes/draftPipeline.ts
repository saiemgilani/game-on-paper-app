/**
 * Page-side step of the draft pipeline (/draft, 'cfb-draft-pipeline'): the picks the URL asks for, the schools they came from and, for one
 * draft, their home states. The reads and the cache policy run in the page frontmatter while the response headers are open. A failed draft
 * list is `null`: the page keeps its heading, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveDraft, retrieveDraftHomes } from '../resources/draftPipeline';
import {
    DRAFT_HOME_FIRST_YEAR, draftGroup, draftHomes, draftPicks, draftRounds, draftSchools, draftSpan, filterPicks, picksByYear, schoolTotals,
    type DraftGroup, type DraftHomes, type DraftPick, type DraftRounds, type DraftSpan, type SchoolTotal,
} from '../utils/draftPipeline';
import { STATE_TILES } from '../utils/hometowns';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export interface DraftView {
    newest: number; span: DraftSpan; from: number; to: number; group: DraftGroup | null; rounds: DraftRounds | null;
    /** the school whose picks are listed, with its page's id when it plays in the FBS */
    school: { id: number; name: string; fbs: boolean } | null;
    state: string | null;
    /** the picks the filters leave, every school's */
    picks: DraftPick[];
    /** those of the school and state picked */
    shown: DraftPick[];
    totals: SchoolTotal[];
    /** the picked school's drafts, under the group and round filters */
    years: { year: number; picks: number; first: number }[];
    /** undefined: more than one draft is shown, or one before home states start. null: the rosters could not be read */
    homes: DraftHomes | null | undefined;
    /** every school with a pick, for the select */
    schools: { id: number; name: string }[];
    /** the schools in the FBS today: they have team and player pages */
    fbsIds: ReadonlySet<number>;
    /** the picks the filters leave, their colleges, and those without one */
    count: { picks: number; colleges: number; unlisted: number };
    /** past the Plus paywall's edge: the newest draft's first colleges only. The filters of the address are ignored */
    locked: boolean;
}
export async function prepareDraft(Astro: AstroGlobal): Promise<DraftView | null> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals), q = locked ? new URLSearchParams() : Astro.url.searchParams;
    try {
        const read = await retrieveDraft();
        const known = draftSchools(read.schools), all = draftPicks(read.rows, known);
        if (!all.length) throw new Error('no row of the draft list is a pick');
        const newest = all[0].year, { span, from, to } = draftSpan(q.get('draft'), newest);
        const schools = [...new Map(all.flatMap((p) => (p.school?.id != null ? [[p.school.id, { id: p.school.id, name: p.school.name }] as const] : []))).values()].sort((a, b) => a.name.localeCompare(b.name));
        const own = schools.find((s) => String(s.id) === q.get('school')) ?? null;
        const filter = { from, to, group: draftGroup(q.get('group')), rounds: draftRounds(q.get('round')) };
        const picks = filterPicks(all, { ...filter, school: null });
        let homes: DraftHomes | null | undefined;
        if (!locked && from === to && from >= DRAFT_HOME_FIRST_YEAR) {
            homes = await retrieveDraftHomes(from).then(draftHomes, (e) => { console.error(`ERROR while reading the ${from - 1} rosters: ${e}`); return null; });
        }
        const wanted = (q.get('state') ?? '').toUpperCase(), state = homes && Object.hasOwn(STATE_TILES, wanted) ? wanted : null;
        const ofSchool = own ? picks.filter((p) => p.school?.id === own.id) : picks;
        if (homes === null) uncacheable(Astro);
        else setCache(Astro, HOLD);
        const totals = schoolTotals(picks), count = { picks: picks.length, colleges: totals.length, unlisted: picks.filter((p) => !p.school).length };
        if (locked) {
            return {
                newest, span, from, to, group: null, rounds: null, state: null, school: null, picks: [], shown: [], years: [], schools: [],
                homes: undefined, fbsIds: known.fbs, totals: totals.slice(0, PLUS_TEASER_ROWS), count, locked,
            };
        }
        return {
            newest, span, from, to, group: filter.group, rounds: filter.rounds, state, picks, homes, schools, fbsIds: known.fbs,
            school: own && { ...own, fbs: known.fbs.has(own.id) },
            shown: state ? ofSchool.filter((p) => p.espnId !== null && homes!.byPlayer.get(p.espnId)?.state === state) : ofSchool,
            totals, count, locked,
            years: own ? picksByYear(filterPicks(all, { ...filter, from: all[all.length - 1].year, to: newest, school: own.id }), all[all.length - 1].year, newest) : [],
        };
    } catch (e) {
        console.error(`ERROR while reading the draft list: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return null;
    }
}
