import type { AstroGlobal } from 'astro';
import { prepareBasketballScoreboard, scoreboardCaches, type BasketballScoreboardPrep } from '../basketball/scoreboard';
export type NbaScoreboardPrep = BasketballScoreboardPrep;
const c = scoreboardCaches('nba');
export const LIVE_SCOREBOARD_CACHE = c.live;
export const PAST_DAY_CACHE = c.pastDay;
export const OLD_DAY_CACHE = c.oldDay;
export const FUTURE_DAY_CACHE = c.futureDay;
export const prepareNbaScoreboard = (Astro: AstroGlobal) => prepareBasketballScoreboard(Astro, 'nba');
