import { env } from "cloudflare:workers"
import type { CacheOptions } from "astro";
import { DateTime, Interval } from "luxon";
import type { ESPNStatus } from "../resources/espn";
import { CURRENT_YEAR } from "./constants";
import { GLOBAL_SCHEDULE_MAP } from "../resources/schedule";
import type { League } from "./league";

export interface SeasonConfig {
    liveGameRefreshRate: number
    scoreboardRefreshRate: number
}

function retrieveSeasonConfig(): SeasonConfig {
    if (env.SEASON_MODE == "normal") {
        return {
            liveGameRefreshRate: 60,
            scoreboardRefreshRate: 60,
        }
    } else {
        return {
            liveGameRefreshRate: 60 * 60 * 24,
            scoreboardRefreshRate: 60 * 60 * 24,
        }
    }
}

export const CURRENT_SEASON_CONFIG = retrieveSeasonConfig();
export const CACHE_TTL_MULTIPLIER = 2;
// The NBA board refreshes every minute all year. SEASON_MODE is the football operator's switch
// and must not slow it down (it flips off-season for football, which is the NBA playoffs).
export const NBA_SCOREBOARD_REFRESH = 60;

// A processor read only requires the status fields used for cache lifetime
// and the optional live state. Header clocks and period labels may be absent.
export type GameCacheStatus = { type: Pick<ESPNStatus['type'], 'completed' | 'name'> & { state?: string } };

export function getGameCacheConfig(date: string, status: GameCacheStatus): CacheOptions {
    // the unit is required: a unitless luxon diff is milliseconds only, so `.days` read 0 and every scheduled game got the hour
    const hoursToKickoff = DateTime.fromISO(date).diff(DateTime.now(), 'hours').hours;
    const isGameWithinOneDay = hoursToKickoff < 24;

    if (status.type.completed) {
        // cache one year for completed games
        return {
            maxAge: 60 * 60 * 24 * 7 * 52,
            tags: ['game-completed', "favorites-enabled"],
        }
    } else if (status.type.name == "STATUS_SCHEDULED" && isGameWithinOneDay) {
        // cache one hour for scheduled games within 24 hours, never past kickoff: nothing purges a pregame page when the
        // game starts. A minute at least, also for a game past kickoff that ESPN still calls scheduled (a delayed start).
        return {
            maxAge: Math.round(Math.max(60, Math.min(60 * 60, hoursToKickoff * 60 * 60))),
            tags: ['game-scheduled-today'],
        }
    } else if (status.type.name == "STATUS_SCHEDULED") {
        // cache one day for scheduled games outside 24 hours
        return {
            maxAge: 60 * 60 * 24,
            tags: ['game-scheduled-future', "favorites-enabled"],
        }
    } else {
        // cache N minutes for live games
        return {
            maxAge: CURRENT_SEASON_CONFIG.liveGameRefreshRate,
            // use SWR here for performance 
            swr: CURRENT_SEASON_CONFIG.liveGameRefreshRate * CACHE_TTL_MULTIPLIER,
            tags: ['game-in-progress', "favorites-enabled"],
        }
    }
}

/**
 * getGameCacheConfig for a basketball game page: the live branch follows the league's all-year refresh (the football
 * SEASON_MODE switch would slow it in the off-season, which is basketball's season); a final that reached here came from
 * the processor (a Data API-served final is cached by the route for a year), so it gets one day; every branch carries `tag`.
 */
export function getBasketballGameCacheConfig(date: string, status: ESPNStatus, refresh: number, tag: string): CacheOptions {
    const base = getGameCacheConfig(date, status);
    const tags = [...(base.tags ?? []), tag];
    if (status.type.completed) return { maxAge: 60 * 60 * 24, tags };
    if (tags.includes('game-in-progress')) return { maxAge: refresh, swr: refresh * CACHE_TTL_MULTIPLIER, tags };
    return { ...base, tags };
}

export function getNbaGameCacheConfig(date: string, status: ESPNStatus): CacheOptions {
    return getBasketballGameCacheConfig(date, status, NBA_SCOREBOARD_REFRESH, 'nba');
}

export function getScheduleCacheConfig(date: Date, season: string | number, seasontype: string | number, week: string | number, hasActiveGames: boolean, league: League = 'cfb'): CacheOptions {
    // GLOBAL_SCHEDULE_MAP is the COLLEGE calendar (bowl/CFP weeks vary by season).
    // Another league has no entry, so decide from what the page itself knows:
    // live games refresh at the scoreboard rate, a past season is done, and a
    // current-season week without live games re-checks hourly.
    if (league !== 'cfb') {
        if (hasActiveGames) {
            return { maxAge: CURRENT_SEASON_CONFIG.scoreboardRefreshRate, swr: CURRENT_SEASON_CONFIG.scoreboardRefreshRate * CACHE_TTL_MULTIPLIER, tags: ['week-in-progress'] };
        }
        if (Number(season) < CURRENT_YEAR) {
            return { maxAge: 60 * 60 * 24 * 365, tags: ['week-complete'] };
        }
        return { maxAge: 60 * 60, swr: 60 * 60, tags: ['week-in-progress'] };
    }
    const espnWeek = (GLOBAL_SCHEDULE_MAP[`${season}`] ?? []).find(s => s.type == `${seasontype}` && s.value == `${week}`)
    // if we can't validate the week against the schedule, check if it has active games. 
    // If it does, reload actively. If not, never reload.
    if (!espnWeek) {
        if (hasActiveGames) {
            return {
                maxAge: 60 * 60 * 24 * 365,
                tags: ['week-complete'],
            }
        } else {
            // cache N minutes for live games
            return {
                maxAge: CURRENT_SEASON_CONFIG.scoreboardRefreshRate,
                // use SWR here for performance 
                swr: CURRENT_SEASON_CONFIG.scoreboardRefreshRate * CACHE_TTL_MULTIPLIER,
                tags: ['week-in-progress'],
            }
        }
    }

    const gameDate = DateTime.fromJSDate(date);
    const startDate = DateTime.fromISO(espnWeek.startDate);
    const endDate = DateTime.fromISO(espnWeek.endDate);
    const gameWeek = Interval.fromDateTimes(startDate, endDate);

    if (gameWeek.contains(gameDate) && hasActiveGames)  {
        // cache N minutes for live games
        return {
            maxAge: CURRENT_SEASON_CONFIG.scoreboardRefreshRate,
            // use SWR here for performance 
            swr: CURRENT_SEASON_CONFIG.scoreboardRefreshRate * CACHE_TTL_MULTIPLIER,
            tags: ['week-in-progress'],
        }
    } else if (gameWeek.contains(gameDate)) {
        // cache if we're in a game week with no active games, reload every hour
        return {
            maxAge: 60 * 60,
            tags: ['week-scheduled-current-week'],
        }
    } else if (!gameWeek.contains(gameDate) && season == CURRENT_YEAR) {
        // if we're not in a game week but in the current season, then reload every day
        return {
            maxAge: 60 * 60 * 24,
            tags: ['week-scheduled-current-season'],
        }
    } else {
        // if we're not in a game week or in the current season, then never reload
        return {
            maxAge: 60 * 60 * 24 * 365,
            tags: ['week-complete'],
        }
    }
}

