/**
 * 'plus-gold-logo' (Jack, 2026-12-13: S3 of the gold GP+ mockups): a browser signed into Plus shows the gold GP+ shield
 * as the Header logo on every page.
 *
 * A render made for a Plus viewer (`locals.plus`, which the middleware keeps out of Workers Caching) draws the gold
 * shield itself and leaves the Plus hint in this browser (myTeams.ts PLUS_HINT_KEY). Any other render can be a cached
 * copy served to everyone, so it draws the blue shield followed by a few bytes of inline script, run before the first
 * paint, that swap in the gold one when the browser holds the hint. The hint is left by /plus and every Plus render, set
 * or cleared by /account from the entitlement, and cleared by a sign-out form or a 401 from /plus/api/teams. No hint, no
 * script or no storage: the blue shield, as today.
 */
import { isFeatureEnabled, isPlusLaunched } from './features';
import { PLUS_HINT_KEY } from './myTeams';

export const PLUS_LOGO_SRC = '/assets/img/favicon-plus.svg';

/**
 * The flag, once Plus has launched (isPlusLaunched, as the menu's " (Plus)" marks): before the launch a Plus viewer's
 * page is everyone's, logo included.
 */
export function plusGoldLogo(locals: Parameters<typeof isFeatureEnabled>[1]): boolean {
    return isFeatureEnabled('plus-gold-logo', locals) && isPlusLaunched(locals);
}

/** Inline, after the logo <img> and its link text: the script's previous element sibling is the image it swaps. */
export const PLUS_LOGO_SWAP =
    `try{if(localStorage.getItem('${PLUS_HINT_KEY}')==='1')document.currentScript.previousElementSibling.src='${PLUS_LOGO_SRC}'}catch(e){}`;

/** This browser is signed into Plus (a render for a Plus viewer, /account with Plus). */
export const PLUS_HINT_SET = `try{localStorage.setItem('${PLUS_HINT_KEY}','1')}catch(e){}`;

/** This browser is not signed into Plus (a sign-out form's onsubmit, /account without Plus). */
export const PLUS_HINT_CLEAR = `try{localStorage.removeItem('${PLUS_HINT_KEY}')}catch(e){}`;
