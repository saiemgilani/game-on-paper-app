import { JSDOM } from 'jsdom';
import { describe, expect, test } from 'vitest';
import { PLUS_NEXT_COOKIE, plusNextCookie, plusNextValue, plusReturnPath } from '../src/utils/plus';
import { rememberPlusReturn } from '../src/utils/plusReturn';

// The in-page "GoP Plus" links (utils/plusReturn.ts): a click remembers the page it was on, for the sign-in or checkout after it.
const page = (url: string) => new JSDOM('<a id="plus" data-plus-return href="/pricing#plus">GoP Plus</a><a id="other" href="/glossary">Glossary</a>', { url });
/** The page script run on `dom`. */
function on(dom: JSDOM) {
    rememberPlusReturn(dom.window.document);
    const click = (id: string) => {
        const a = dom.window.document.getElementById(id)!;
        a.addEventListener('click', (e) => e.preventDefault());  // jsdom cannot navigate
        a.click();
    };
    const saved = () => dom.window.document.cookie.match(new RegExp(`${PLUS_NEXT_COOKIE}=([^;]*)`))?.[1] ?? null;
    return { click, saved };
}

describe('rememberPlusReturn', () => {
    test('a marked link saves the page and its query, in the form the sign-in reads; other links save nothing', () => {
        const { click, saved } = on(page('https://gameonpaper.com/nba/compare?ids=1,2&season=2026#impact'));
        click('other');
        expect(saved()).toBeNull();
        click('plus');
        expect(plusReturnPath(saved())).toBe('/nba/compare?ids=1,2&season=2026');
    });

    test('it replaces a page the gate saved earlier: the cookie is not HttpOnly, which a script could not overwrite', () => {
        const dom = page('https://gameonpaper.com/nba/player/1');
        const set = plusNextCookie(plusNextValue('/search/seasons')!, 'https://gameonpaper.com/search/seasons');
        // set as a response does (HttpOnly honored), not through document.cookie
        dom.cookieJar.setCookieSync(set, 'https://gameonpaper.com/');
        const { click, saved } = on(dom);
        click('plus');
        expect(plusReturnPath(saved())).toBe('/nba/player/1');
    });
});
