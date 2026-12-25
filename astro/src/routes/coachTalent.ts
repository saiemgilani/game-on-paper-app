/**
 * Page-side steps of the coach view and the NFL column of talent and results (/talent, 'cfb-talent-results'). A failed draft list leaves its
 * column out and the page uncached; a failed coach table answers 503.
 */
import type { AstroGlobal } from 'astro';
import { retrieveCoachTalent } from '../resources/coachTalent';
import { retrieveDraft } from '../resources/draftPipeline';
import { coachTalent, type CoachTalent } from '../utils/coachTalent';
import { DRAFT_FIRST_YEAR, draftPicks, draftSchools, type DraftPick } from '../utils/draftPipeline';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

async function draftList(Astro: AstroGlobal): Promise<{ picks: DraftPick[]; newest: number } | null> {
    try {
        const read = await retrieveDraft(), picks = draftPicks(read.rows, draftSchools(read.schools));
        if (!picks.length) throw new Error('no row of the draft list is a pick');
        return { picks, newest: picks[0].year };
    } catch (e) {
        console.error(`ERROR while reading the draft list: ${e}`);
        uncacheable(Astro);
        return null;
    }
}

/** Team id to the players drafted the spring after `season`. Null when that draft is not held yet, is before the list, or could not be read. */
export async function prepareTalentPicks(Astro: AstroGlobal, season: number): Promise<Map<number, number> | null> {
    if (season + 1 < DRAFT_FIRST_YEAR) return null;
    const draft = await draftList(Astro);
    if (!draft || season + 1 > draft.newest) return null;
    const out = new Map<number, number>();
    for (const p of draft.picks) if (p.year === season + 1 && p.school?.id != null) out.set(p.school.id, (out.get(p.school.id) ?? 0) + 1);
    return out;
}

export type TalentView = 'team' | 'coach' | 'current';
export const talentView = (raw: string | null): TalentView => (raw === 'coach' || raw === 'current' ? raw : 'team');

export interface CoachTalentProps { view: 'coach' | 'current'; coaches: CoachTalent[] | null; newestDraft: number | null }
export async function prepareCoachTalent(Astro: AstroGlobal, view: 'coach' | 'current'): Promise<CoachTalentProps> {
    Astro.locals.league = 'cfb';
    try {
        const read = await retrieveCoachTalent();
        // before the draft list, so its failure has the last word on the cache
        setCache(Astro, HOLD);
        const draft = await draftList(Astro);
        const all = coachTalent(read.talent, read.results, read.coaches, draft);
        if (!all.length) throw new Error('no coach has enough seasons');
        return { view, newestDraft: draft?.newest ?? null, coaches: view === 'current' ? all.filter((c) => c.current) : all };
    } catch (e) {
        console.error(`ERROR while reading the head coaches: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { view, newestDraft: null, coaches: null };
    }
}
