import { PLUS_NEXT_COOKIE, PLUS_NEXT_TTL_S } from './plusNext';

/**
 * A click on an `a[data-plus-return]` (a link to the Plus card or the sign-in form) remembers the page it sits on, so the
 * sign-in that follows lands back here. From the browser, because these links sit on cached free pages, where a server
 * Set-Cookie would hand one reader's page to everyone. The server checks the value before any redirect
 * (utils/plus.ts plusReturnPath).
 */
export function rememberPlusReturn(doc: Document = document): void {
    for (const a of doc.querySelectorAll('a[data-plus-return]')) {
        a.addEventListener('click', () => {
            const { protocol, pathname, search } = doc.location;
            doc.cookie = `${PLUS_NEXT_COOKIE}=${encodeURIComponent(pathname + search)}; Path=/; Max-Age=${PLUS_NEXT_TTL_S};${protocol === 'https:' ? ' Secure;' : ''} SameSite=Lax`;
        });
    }
}
