/** 'compact-view' (ACC-2026-0617): the reader's choice to hide the notes at the top of data pages, kept in this browser (CompactView.astro). */

export const COMPACT_KEY = 'gop:compact';

/** Runs in the <head>: the attribute the hiding rule reads, set before the page is painted. */
export const COMPACT_HEAD_SCRIPT = `try{if(localStorage.getItem('${COMPACT_KEY}')==='1')document.documentElement.setAttribute('data-compact','')}catch(e){}`;

export function initCompactView(doc: Document, getStore: () => Pick<Storage, 'setItem' | 'removeItem'>): void {
    const root = doc.getElementById('compact-view');
    const button = root?.querySelector('button');
    if (!root || !button || !doc.querySelector('[data-intro]')) return;
    const page = doc.documentElement;
    const show = () => {
        const on = page.hasAttribute('data-compact');
        button.classList.toggle('active', on);
        button.setAttribute('aria-pressed', String(on));
        return on;
    };
    button.addEventListener('click', () => {
        page.toggleAttribute('data-compact');
        const on = show();
        // storage off: the choice holds for this page only
        try { if (on) getStore().setItem(COMPACT_KEY, '1'); else getStore().removeItem(COMPACT_KEY); } catch { /* as above */ }
    });
    show();
    root.hidden = false;
}
