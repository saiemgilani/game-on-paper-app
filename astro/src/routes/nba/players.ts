import type { AstroGlobal } from 'astro';
import { prepareBasketballPlayers, type BasketballPlayersParams } from '../basketball/players';
export type NbaPlayersParams = BasketballPlayersParams;
export const prepareNbaPlayers = (Astro: AstroGlobal) => prepareBasketballPlayers(Astro, 'nba');
