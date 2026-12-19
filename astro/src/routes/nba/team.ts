import type { AstroGlobal } from 'astro';
import { prepareBasketballTeam, type BasketballTeamParams } from '../basketball/team';
export type NbaTeamParams = BasketballTeamParams;
export const prepareNbaTeam = (Astro: AstroGlobal) => prepareBasketballTeam(Astro, 'nba');
