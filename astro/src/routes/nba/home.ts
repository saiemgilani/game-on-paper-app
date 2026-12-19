import type { AstroGlobal } from 'astro';
import { prepareBasketballHome, type BasketballHomeParams } from '../basketball/home';
export type NbaHomeParams = BasketballHomeParams;
export const prepareNbaHome = (Astro: AstroGlobal, path = '/') => prepareBasketballHome(Astro, 'nba', path);
