/**
 * Page-side steps of the head coach pages: wins above expected (/head-coaches, 'cfb-coach-wins'), records and careers (/head-coaches/records and
 * /head-coaches/<coach>, 'cfb-coach-records'), side by side (/head-coaches/compare, 'cfb-coach-compare'), the last three seasons
 * (/head-coaches/recent, 'cfb-coach-recent') and the hot seat (/head-coaches/hot-seat, 'cfb-coach-hot-seat'). A failed read answers 503 uncached, with null in the props. Once Plus launched, a reader without it
 * gets this season's first coaches by wins above expected (`locked`); the other pages are Plus whole (utils/plus.ts isPlusBoardView).
 */
import type { AstroGlobal } from 'astro';
import { retrieveCoachGames, retrieveCoachStyles, retrieveNflCareer } from '../resources/headCoaches';
import type { SDVCoachCareer } from '../resources/sdv/tendencies';
import type { NflTeam } from '../utils/coachNfl';
import { seatBoard, seatSeasons, type SeatRow } from '../utils/coachSeat';
import { METRIC_YEAR } from '../utils/constants';
import {
    COACH_FIRST_SEASON, aboveBoard, career, coachNames, coachSeasons, compareLines, comparePicks, leaderSort, leaders, recentBoard,
    type AboveRow, type AboveSort, type Career, type CoachGame, type CompareBy, type CompareLine, type LeaderFilter, type LeaderRow, type RecentRow,
} from '../utils/headCoaches';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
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

/** `total` counts the coaches of the whole list, `rows` holds the ones shown. */
export interface CoachWinsProps { season: number | null; sort: AboveSort; seasons: number[]; rows: AboveRow[] | null; total: number; locked: boolean }
export async function prepareCoachWins(Astro: AstroGlobal): Promise<CoachWinsProps> {
    const all = await games(Astro), q = Astro.url.searchParams, sort = q.get('sort') === 'rate' ? 'rate' : 'total';
    if (!all) return { season: null, sort, seasons: [], rows: null, total: 0, locked: false };
    const seasons = coachSeasons(all);
    if (playerSectionLocked(Astro.locals)) {
        const now = aboveBoard(all, seasons[0], 'total');
        return { season: seasons[0], sort: 'total', seasons, rows: now.slice(0, PLUS_TEASER_ROWS), total: now.length, locked: true };
    }
    const season = known(q.get('season'), seasons), rows = aboveBoard(all, season, sort);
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
export interface CoachCareerProps { slug: string; career: Career | null; /** NFL seasons, newest first; null when their read failed */ nfl: NflTeam[] | null }
export async function prepareCoachCareer(Astro: AstroGlobal): Promise<CoachCareerProps | undefined> {
    const slug = Astro.params.coach ?? '', all = await games(Astro);
    if (!all) return { slug, career: null, nfl: [] };
    const one = career(all, slug);
    if (!one) return undefined;
    try {
        return { slug, career: one, nfl: await retrieveNflCareer(one.coach) };
    } catch (e) {
        console.error(`ERROR while reading ${one.coach}'s NFL seasons: ${e}`);
        uncacheable(Astro);
        return { slug, career: one, nfl: null };
    }
}

export interface ComparedCoach { coach: string; slug: string; career: Career; style: SDVCoachCareer | null }
export interface CoachCompareProps { by: CompareBy; names: string[]; coaches: ComparedCoach[] | null; lines: CompareLine[]; dropped: number; styles: boolean }
export async function prepareCoachCompare(Astro: AstroGlobal): Promise<CoachCompareProps> {
    const all = await games(Astro), q = Astro.url.searchParams, by: CompareBy = q.get('by') === 'year' ? 'year' : 'season';
    if (!all) return { by, names: [], coaches: null, lines: [], dropped: 0, styles: false };
    const { picks, dropped } = comparePicks(q.getAll('coach'), all);
    let styles: Map<string, SDVCoachCareer> | null = null;
    if (picks.length) try { styles = await retrieveCoachStyles(); } catch (e) {
        console.error(`ERROR while reading the coaches' styles: ${e}`);
        uncacheable(Astro);
    }
    const coaches = picks.map((p) => ({ ...p, career: career(all, p.slug)!, style: styles?.get(p.coach) ?? null }));
    return { by, names: coachNames(all).map((n) => n.coach), coaches, lines: compareLines(all, picks.map((p) => p.coach), by), dropped, styles: styles !== null };
}

export interface CoachRecentProps { seasons: number[]; rows: RecentRow[] | null; /** teams in the whole list */ total: number }
export async function prepareCoachRecent(Astro: AstroGlobal): Promise<CoachRecentProps> {
    const all = await games(Astro);
    if (!all) return { seasons: [], rows: null, total: 0 };
    const { seasons, rows } = recentBoard(all);
    return { seasons, rows, total: rows.length };
}

export interface CoachSeatProps { season: number; seasons: number[]; rows: SeatRow[] | null; /** teams that opened the season under an interim */ interim: number }
export async function prepareCoachSeat(Astro: AstroGlobal): Promise<CoachSeatProps> {
    const all = await games(Astro);
    if (!all) return { season: METRIC_YEAR, seasons: [], rows: null, interim: 0 };
    const seasons = seatSeasons(all), season = known(Astro.url.searchParams.get('season'), seasons) ?? seasons[0];
    return { season, seasons, ...seatBoard(all, season) };
}
