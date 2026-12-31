/**
 * Page-side step of the high school page (/high-schools, 'cfb-high-schools'): the season, state, search and school the URL asks for. A
 * failed roster read is `null`: the page keeps its heading, answers 503 and is never cached. A failed draft list costs the picks only.
 */
import type { AstroGlobal } from 'astro';
import { retrieveDraftPicks, retrieveDraftSchools } from '../resources/draftPipeline';
import { retrieveNcaaRosters } from '../resources/highSchools';
import { METRIC_YEAR } from '../utils/constants';
import { draftPicks, draftSchools } from '../utils/draftPipeline';
import { HIGH_SCHOOL_FIRST_SEASON, findHighSchools, highSchoolSlug, highSchools, ranked, type HighSchool } from '../utils/highSchools';
import { STATE_TILES } from '../utils/hometowns';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export interface HighSchoolView {
    season: number; seasons: number[];
    /** false: the season has no rosters yet */
    ready: boolean;
    /** the draft after the season. undefined: not held yet. null: the list could not be read */
    draft: number | null | undefined;
    /** a state's code, a country, or null for all of them */
    state: string | null; q: string;
    /** every place with a player, states first */
    places: { key: string; schools: number }[];
    /** the schools the state and the search leave, in order */
    schools: HighSchool[];
    /** the school picked, with its rank in the whole country */
    school: HighSchool | null;
    /** every school of the season */
    total: number;
    /** roster rows, those that name a high school, the next draft's picks, and those found among them */
    rows: number; named: number; drafted: number; picks: number;
    /** past the Plus paywall's edge: the season's first schools only, without their players' names */
    locked: boolean;
}

export async function prepareHighSchools(Astro: AstroGlobal): Promise<HighSchoolView | null> {
    Astro.locals.league = 'cfb';
    const params = Astro.url.searchParams, locked = playerSectionLocked(Astro.locals);
    const seasons = Array.from({ length: METRIC_YEAR - HIGH_SCHOOL_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i);
    const season = seasons.find((s) => String(s) === params.get('season')) ?? METRIC_YEAR;
    try {
        const [rows, schoolRows, draftRows] = await Promise.all([
            retrieveNcaaRosters(season), retrieveDraftSchools(),
            retrieveDraftPicks().catch((e) => { console.error(`ERROR while reading the draft list for the high schools: ${e}`); return null; }),
        ]);
        const colleges = draftSchools(schoolRows), all = draftRows && draftPicks(draftRows, colleges);
        const next = all && all.filter((p) => p.year === season + 1);
        const board = highSchools(rows, colleges, next ?? []);
        const counts = new Map<string, number>();
        for (const s of board.schools) counts.set(s.state, (counts.get(s.state) ?? 0) + 1);
        const us = (key: string) => Object.hasOwn(STATE_TILES, key);
        const places = [...counts].filter(([key]) => key !== '').map(([key, schools]) => ({ key, schools }))
            .sort((a, b) => Number(us(b.key)) - Number(us(a.key)) || (STATE_TILES[a.key]?.[0] ?? a.key).localeCompare(STATE_TILES[b.key]?.[0] ?? b.key));
        const state = places.find((p) => p.key.toLowerCase() === params.get('state')?.toLowerCase())?.key ?? null;
        const slug = params.get('school'), q = (params.get('q') ?? '').trim().slice(0, 60);
        const inState = state ? ranked(board.schools.filter((s) => s.state === state)) : board.schools;
        // a failed draft read, or rosters not loaded yet, must not stay on the page for hours
        if (next === null || !rows.length) uncacheable(Astro);
        else setCache(Astro, HOLD);
        const base = {
            season, seasons, ready: rows.length > 0, draft: next === null ? null : next.length ? season + 1 : undefined, locked,
            total: board.schools.length, rows: board.rows, named: board.named, drafted: next?.length ?? 0, picks: board.picks,
        };
        if (locked) return { ...base, state: null, q: '', places: [], schools: board.schools.slice(0, PLUS_TEASER_ROWS), school: null };
        return {
            ...base, state, q, places,
            schools: q ? findHighSchools(inState, q) : inState,
            // a name alone finds the school with the most players of that name
            school: slug ? board.schools.find((s) => highSchoolSlug(s.key) === slug && (!state || s.state === state)) ?? null : null,
        };
    } catch (e) {
        console.error(`ERROR while reading the ${season} high schools: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return null;
    }
}
