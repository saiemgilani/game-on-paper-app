/**
 * Where a page keeps what syncs with an account (My teams, starred players). While the preview switcher shows the page as
 * someone else (utils/viewAs.ts), that is this tab's own storage: a change made there is gone with the tab and never waits
 * to be sent to the account this browser is signed in to.
 */
export function viewStore(doc: Document, win: Pick<Window, 'localStorage' | 'sessionStorage'>): Storage {
    const view = doc.getElementById('preview-bar')?.dataset.view ?? '';
    return ['free', 'plus', 'pro'].includes(view) ? win.sessionStorage : win.localStorage;
}
