import type { AstroGlobal } from 'astro';
import { prepareBasketballLeaders, type BasketballLeadersParams } from '../basketball/leaders';
export type NbaLeadersParams = BasketballLeadersParams;
export const prepareNbaLeaders = (Astro: AstroGlobal) => prepareBasketballLeaders(Astro, 'nba');
