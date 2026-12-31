/**
 * 'plus-gold-logo' (Jack, 2026-12-13: S3 of the gold GP+ mockups): a browser signed into Plus shows the gold GP+ shield
 * as the Header logo on every page.
 *
 * A render made for a Plus viewer (`locals.plus`, or `locals.pro`: every Pro tier includes Plus; the middleware keeps both
 * out of Workers Caching) draws the gold
 * shield itself and leaves the Plus hint in this browser (plusHint.ts PLUS_HINT_KEY). Any other render can be a cached
 * copy served to everyone, so it draws the blue shield followed by a few bytes of inline script, run before the first
 * paint, that swap in the gold one when the browser holds the hint. The hint is left by /plus and every Plus render, set
 * or cleared by /account from the entitlement, and cleared by a sign-out form or a 401 from /plus/api/teams. No hint, no
 * script or no storage: the blue shield, as today.
 */
import { isFeatureEnabled } from './features';
import { PLUS_HINT_KEY } from './plusHint';
import { hasPlus } from './pro';
import { isSimulated, simulatedPlus } from './viewAs';

export const PLUS_LOGO_SRC = '/assets/img/favicon-plus.svg';

type Locals = Parameters<typeof isFeatureEnabled>[1];

/** The flag: the Header's swap script (the same bytes for every viewer). */
export function plusGoldLogo(locals: Locals): boolean {
    return isFeatureEnabled('plus-gold-logo', locals);
}

/** The server knows Plus here: the flag and 'gop-plus' on for the request (without Plus itself, nobody's page differs). */
export function plusGoldServer(locals: Locals): boolean {
    return plusGoldLogo(locals) && isFeatureEnabled('gop-plus', locals);
}

/**
 * A render the middleware made for a viewer with Plus (a Plus row, or any Pro tier), never one it caches, with the
 * server's half on: it draws the gold shield and keeps the hint.
 */
export function plusGoldViewer(locals: App.Locals): boolean {
    // a preview view of Plus or Pro (utils/viewAs.ts) has no hint in the browser, so every page draws it here
    return plusGoldServer(locals) && (hasPlus(locals.plus) || hasPlus(locals.pro) || (isSimulated(locals) && !!simulatedPlus(locals)));
}

/** Inline, after the logo <img> and its link text: the script's previous element sibling is the image it swaps. */
export const PLUS_LOGO_SWAP =
    `try{if(localStorage.getItem('${PLUS_HINT_KEY}')==='1')document.currentScript.previousElementSibling.src='${PLUS_LOGO_SRC}'}catch(e){}`;

/** This browser is signed into Plus (a render for a Plus viewer, /account with Plus). */
export const PLUS_HINT_SET = `try{localStorage.setItem('${PLUS_HINT_KEY}','1')}catch(e){}`;

/**
 * This browser is not signed into Plus (/account without Plus, and every sign-out form's onsubmit, whatever the flags:
 * a signed-out browser keeps no hint, so a later flag change never shows it the gold shield).
 */
export const PLUS_HINT_CLEAR = `try{localStorage.removeItem('${PLUS_HINT_KEY}')}catch(e){}`;

const BLUE_SRC = '/assets/img/favicon.svg';

/**
 * /account, at the end of the page: the entitlement it read sets or drops the hint, and corrects the Header's shield,
 * which the swap drew from the old hint before this page knew better.
 */
export function plusHintSync(hasPlus: boolean): string {
    return (hasPlus ? PLUS_HINT_SET : PLUS_HINT_CLEAR)
        + `try{document.querySelector('img[data-flag="plus-gold-logo"]').src='${hasPlus ? PLUS_LOGO_SRC : BLUE_SRC}'}catch(e){}`;
}
