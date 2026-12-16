/**
 * G1 ('quarter-heat-matrix'): the Team Stats panel's View select. "By period" hides everything else in the panel body
 * (the island with its "Show only" select and tables, the phone tab strip, the fourth-down table) and shows the
 * matrix (components/game/metrics/PeriodMatrix.astro); "Tables" puts back exactly what it hid. A `#period-matrix` link
 * opens the matrix, and a jump to a section it hides (4th Downs, under 'decision-in-team-stats') goes back to the tables
 * first. Kept out of utils/periodMatrix.ts so the page script does not bundle the row list.
 */

export const VIEW_SELECT_ID = 'team-stats-view';
export const MATRIX_HASH = '#period-matrix';

/** Wire the select once the page has the matrix; a page without either is left alone. */
export function wirePeriodMatrixView(doc: Document, win: Window & typeof globalThis): void {
    const select = doc.getElementById(VIEW_SELECT_ID) as HTMLSelectElement | null;
    const matrix = doc.getElementById(MATRIX_HASH.slice(1));
    const body = matrix?.parentElement;
    if (!select || !matrix || !body) return;
    const show = (view: string) => {
        const on = view === 'matrix';
        matrix.hidden = !on;
        for (const el of Array.from(body.children) as HTMLElement[]) {
            if (el === matrix) continue;
            if (on && !el.hidden) {
                el.hidden = true;
                el.dataset.periodMatrixHid = '';
            } else if (!on && el.dataset.periodMatrixHid !== undefined) {
                el.hidden = false;
                delete el.dataset.periodMatrixHid;
            }
        }
        if (select.value !== view) select.value = view;
        doc.dispatchEvent(new win.Event('gop:team-stats-view')); // GamePhoneBlock.astro: the panel is a tabpanel only while its tabs show
    };
    select.addEventListener('change', () => show(select.value));
    /** Shows the view a `#id` is in, and returns its element; nothing for an id outside the panel's body. */
    const reveal = (href: string | null | undefined): HTMLElement | undefined => {
        if (href === MATRIX_HASH) {
            show('matrix');
            return matrix;
        }
        if (matrix.hidden || !href?.startsWith('#') || href.length < 2) return;
        const target = doc.getElementById(href.slice(1));
        if (!target || matrix.contains(target) || target === body || !body.contains(target)) return;
        show('tables');
        return target;
    };
    // the browser already tried to scroll to the hidden target (the page's own address, an edited one, Back), so scroll again
    const fromHash = () => reveal(win.location.hash)?.scrollIntoView?.();
    fromHash();
    win.addEventListener('hashchange', fromHash);
    // capture phase: before the section picker's own scroll (NavScroller.astro) and an anchor's default jump, as
    // GamePhoneBlock.astro's tabs do. A link to the hash already in the address fires no hashchange, so this covers it
    doc.addEventListener('change', (e) => {
        const t = e.target as HTMLSelectElement;
        if (t.id === 'game-section-picker') reveal(t.value);
    }, true);
    doc.addEventListener('click', (e) => reveal((e.target as HTMLElement).closest?.('a[href^="#"]')?.getAttribute('href')), true);
}
