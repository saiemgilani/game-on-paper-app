import type { AstroGlobal } from 'astro';
import { prepareBasketballPlayer, type BasketballPlayerParams } from '../basketball/player';
export type NbaPlayerParams = BasketballPlayerParams;
export const prepareNbaPlayer = (Astro: AstroGlobal) => prepareBasketballPlayer(Astro, 'nba');
