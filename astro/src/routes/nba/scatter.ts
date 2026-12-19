import type { AstroGlobal } from 'astro';
import { prepareBasketballScatter, type BasketballScatterParams } from '../basketball/scatter';
export type NbaScatterParams = BasketballScatterParams;
export const prepareNbaScatter = (Astro: AstroGlobal) => prepareBasketballScatter(Astro, 'nba');
