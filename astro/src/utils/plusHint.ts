/**
 * The Plus hint: this browser has been signed into Plus. "My teams" sync (myTeams.ts) and the Header's gold shield
 * ('plus-gold-logo', plusLogo.ts) read it. Its own module so the Header, on every page, does not import the My teams
 * script (and the game page's lean stylesheet does not scan it: scripts/lean-css.mjs).
 */
export const PLUS_HINT_KEY = 'gop:plus';
