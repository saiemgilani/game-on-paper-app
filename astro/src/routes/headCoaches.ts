/**
 * Page-side steps of the head coach pages: wins above expected (/head-coaches, 'cfb-coach-wins'), records and careers (/head-coaches/records and
 * /head-coaches/<coach>, 'cfb-coach-records'), side by side (/head-coaches/compare, 'cfb-coach-compare') and the last three seasons
 * (/head-coaches/recent, 'cfb-coach-recent'). A failed read answers 503 uncached, with null in the props. Once Plus launched, a reader without it
 * gets the first coaches of each list, two coaches' records side by side, and no wins above expected on a career (`locked`).
 */
import type { AstroGlobal } from 'astro';
import { retrieveCoachGames, retrieveCoachStyles, retrieveNflCareer } from '../resources/headCoaches';
import type { SDVCoachCareer } from '../resources/sdv/tendencies';
import type { NflTeam } from '../utils/coachNfl';
import {
    COACH_FIRST_SEASON, aboveBoard, career, coachNames, coachSeasons, compareLines, comparePicks, leaderSort, leaders, recentBoard,
    type AboveRow, type AboveSort, type Career, type CoachGame, type CompareBy, type CompareLine, type LeaderFilter, type LeaderRow, type RecentRow,
} from '../utils/headCoaches';
import { PLUS_TEASER_ROWS, playerSectionLocked, teaserCutsBoard } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

async function games(Astro: AstroGlobal): Promise<CoachGame[] | null> {
    Astro.locals.league = 'cfb';
    try {
        const all = await retrieveCoachGames();
        setCache(Astro, HOLD);
        return all;
    } catch (e) {
        console.error(`ERROR while reading the head coaches' games: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return null;
    }
}
const known = (raw: string | null, seasons: readonly number[]): number | null => { const n = Number(raw); return raw && seasons.includes(n) ? n : null; };

/** A career without its wins above expected, for a reader without Plus. */
const recordsOnly = (c: Career): Career => ({
    ...c, measure: null, more: null, less: null,
    schools: c.schools.map((s) => ({ ...s, measure: null, before: null, seasons: s.seasons.map((y) => ({ ...y, measure: null })) })),
});

/** `total` counts the coaches of the whole list, `rows` holds the ones shown. */
export interface CoachWinsProps { season: number | null; sort: AboveSort; seasons: number[]; rows: AboveRow[] | null; total: number; locked: boolean }
export async function prepareCoachWins(Astro: AstroGlobal): Promise<CoachWinsProps> {
    const all = await games(Astro), q = Astro.url.searchParams, sort = q.get('sort') === 'rate' ? 'rate' : 'total';
    if (!all) return { season: null, sort, seasons: [], rows: null, total: 0, locked: false };
    const careers = playerSectionLocked(Astro.locals) ? aboveBoard(all, null, 'total') : null;
    if (careers && teaserCutsBoard(careers.length)) return { season: null, sort: 'total', seasons: [], rows: careers.slice(0, PLUS_TEASER_ROWS), total: careers.length, locked: true };
    const seasons = coachSeasons(all), season = known(q.get('season'), seasons), rows = aboveBoard(all, season, sort);
    return { season, sort, seasons, rows, total: rows.length, locked: false };
}

/** Rows on the leaders board; every coach is in the list of names above it. */
export const LEADER_ROWS = 100;
export interface CoachRecordsProps { filter: LeaderFilter; seasons: number[]; names: { coach: string; slug: string }[]; rows: LeaderRow[] | null; total: number }
export async function prepareCoachRecords(Astro: AstroGlobal): Promise<CoachRecordsProps> {
    const all = await games(Astro), q = Astro.url.searchParams;
    const seasons = all ? coachSeasons(all) : [], a = known(q.get('from'), seasons) ?? COACH_FIRST_SEASON, b = known(q.get('to'), seasons) ?? seasons[0] ?? COACH_FIRST_SEASON;
    const filter: LeaderFilter = { from: Math.min(a, b), to: Math.max(a, b), active: q.get('active') === '1', sort: leaderSort(q.get('sort')) };
    if (!all) return { filter, seasons, names: [], rows: null, total: 0 };
    const rows = leaders(all, filter);
    return { filter, seasons, names: coachNames(all), rows: rows.slice(0, LEADER_ROWS), total: rows.length };
}

/** `career` null is a failed read; a name no coach has answers undefined, for the page's 404. */
export interface CoachCareerProps { slug: string; career: Career | null; /** NFL seasons, newest first; null when their read failed */ nfl: NflTeam[] | null; /** the wins above expected are left out for want of Plus */ locked: boolean }
export async function prepareCoachCareer(Astro: AstroGlobal): Promise<CoachCareerProps | undefined> {
    const slug = Astro.params.coach ?? '', all = await games(Astro);
    if (!all) return { slug, career: null, nfl: [], locked: false };
    const whole = career(all, slug);
    if (!whole) return undefined;
    const locked = playerSectionLocked(Astro.locals), one = locked ? recordsOnly(whole) : whole;
    try {
        return { slug, career: one, nfl: await retrieveNflCareer(one.coach), locked };
    } catch (e) {
        console.error(`ERROR while reading ${one.coach}'s NFL seasons: ${e}`);
        uncacheable(Astro);
        return { slug, career: one, nfl: null, locked };
    }
}

export interface ComparedCoach { coach: string; slug: string; career: Career; style: SDVCoachCareer | null }
/** Coaches a reader without Plus can put side by side, by record. */
const FREE_COACHES = 2;
export interface CoachCompareProps { locked: boolean; by: CompareBy; names: string[]; coaches: ComparedCoach[] | null; lines: CompareLine[]; dropped: number; styles: boolean }
export async function prepareCoachCompare(Astro: AstroGlobal): Promise<CoachCompareProps> {
    const all = await games(Astro), q = Astro.url.searchParams, locked = playerSectionLocked(Astro.locals), by: CompareBy = !locked && q.get('by') === 'year' ? 'year' : 'season';
    if (!all) return { locked, by, names: [], coaches: null, lines: [], dropped: 0, styles: false };
    const { picks, dropped } = comparePicks(q.getAll('coach'), all);
    if (locked) {
        const coaches = picks.slice(0, FREE_COACHES).map((p) => ({ ...p, career: recordsOnly(career(all, p.slug)!), style: null }));
        return { locked, by, names: coachNames(all).map((n) => n.coach), coaches, lines: [], dropped: dropped + picks.length - coaches.length, styles: false };
    }
    let styles: Map<string, SDVCoachCareer> | null = null;
    if (picks.length) try { styles = await retrieveCoachStyles(); } catch (e) {
        console.error(`ERROR while reading the coaches' styles: ${e}`);
        uncacheable(Astro);
    }
    const coaches = picks.map((p) => ({ ...p, career: career(all, p.slug)!, style: styles?.get(p.coach) ?? null }));
    return { locked, by, names: coachNames(all).map((n) => n.coach), coaches, lines: compareLines(all, picks.map((p) => p.coach), by), dropped, styles: styles !== null };
}

export interface CoachRecentProps { seasons: number[]; rows: RecentRow[] | null; /** teams in the whole list */ total: number; locked: boolean }
export async function prepareCoachRecent(Astro: AstroGlobal): Promise<CoachRecentProps> {
    const all = await games(Astro);
    if (!all) return { seasons: [], rows: null, total: 0, locked: false };
    const { seasons, rows } = recentBoard(all), total = rows.length, locked = playerSectionLocked(Astro.locals) && teaserCutsBoard(total);
    return { seasons, rows: locked ? rows.slice(0, PLUS_TEASER_ROWS) : rows, total, locked };
}
