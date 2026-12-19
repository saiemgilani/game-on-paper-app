import type { AstroGlobal } from 'astro';
import { prepareBasketballTeams, type BasketballTeamsParams } from '../basketball/teams';
export type NbaTeamsParams = BasketballTeamsParams;
export const prepareNbaTeams = (Astro: AstroGlobal) => prepareBasketballTeams(Astro, 'nba');
