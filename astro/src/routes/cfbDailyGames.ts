/**
 * Page-side step of /play, college football's daily games ('cfb-daily-games', ACC-2026-0542): a day's four games (?date=, one of the last
 * 30 days; else today in New York), dealt by utils/cfbDailyGames.ts from finished seasons. No page is kept past midnight there: today's games
 * change, and the oldest day closes. What the reader has played is the browser's (localStorage), so one cached page serves everyone.
 */
import type { AstroGlobal } from 'astro';
import { retrieveAllRankings, retrieveBigSeasons, retrieveRegularGames, retrieveTeamSeasons } from '../resources/cfbDailyGames';
import { dailyGames, rankingsOf, type DailyGames, type SeasonTeam } from '../utils/cfbDailyGames';
import { parseDay, secondsLeft, today } from '../utils/miniGames';
import { cleanTextForTeam } from '../utils/misc';
import { playerSectionLocked } from '../utils/plus';
import { teamAbbr } from '../utils/teams';
import { setCache, uncacheable } from './basketball/cache';

export interface CfbDailyGamesProps {
    day: string;
    /** the day is today's */
    live: boolean;
    /** null when a read failed, and for a past day this reader needs Plus for */
    games: DailyGames | null;
    /** Plus launched and this reader is without it: today's games only */
    locked: boolean;
}
export const cfbPlayHref = (day: string | null) => `/play${day ? `?date=${day}` : ''}`;
const HOLD = 6 * 60 * 60;

/** Null for a day that isn't one, or is still to come. */
export async function prepareCfbDailyGames(Astro: AstroGlobal, now = new Date()): Promise<CfbDailyGamesProps | null> {
    Astro.locals.league = 'cfb';
    const day = parseDay(Astro.url.searchParams.get('date'), now);
    if (!day) { uncacheable(Astro); return null; }
    const live = day === today(now), started = performance.now(), locked = playerSectionLocked(Astro.locals);
    if (locked && !live) { uncacheable(Astro); return { day, live, games: null, locked }; }
    try {
        // the rankings say which two seasons' games to read
        const [ranks, players, names] = await Promise.all([retrieveAllRankings(), retrieveBigSeasons(), retrieveTeamSeasons()]);
        const rankings = rankingsOf(day, ranks);
        const schedules = rankings ? await Promise.all([rankings.resume.season, rankings.four.season].map(retrieveRegularGames)) : [];
        const after = new Date(now.getTime() + performance.now() - started); // the reads take time, and the page is kept from here on
        const teams = new Map(names.map((r): [string, SeasonTeam] => {
            const clean = (text: string) => cleanTextForTeam(text, r.team_id);
            return [`${r.team_id} ${r.season}`, { name: clean(r.pos_team), abbr: clean(teamAbbr('cfb', r.team_id, r.pos_team)), conference: r.conference ?? 'FBS Independents' }];
        }));
        const games = dailyGames(day, rankings, schedules.flat(), players, (id, season) => teams.get(`${id} ${season}`));
        // a day some table was missing for is not a day without games: what could be dealt is shown, said in the log and not kept
        const missing = Object.entries(games).flatMap(([key, game]) => (game ? [] : [key]));
        if (missing.length) console.error(`ERROR while dealing the college football games for ${day}: nothing for ${missing.join(', ')} from ${ranks.length} ranks, ${players.length} player seasons, ${names.length} team seasons and ${schedules.flat().length} games`);
        if (missing.length || today(after) !== today(now)) uncacheable(Astro);
        else setCache(Astro, { maxAge: Math.min(HOLD, secondsLeft(after)), swr: 0, tags: ['season', 'playoff'] });
        return { day, live, games, locked };
    } catch (err) {
        console.error(`ERROR while dealing the college football games for ${day}: ${err}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { day, live, games: null, locked };
    }
}
