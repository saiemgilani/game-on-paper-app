/**
 * G1 / G30 ('quarter-heat-matrix'): the "By period" pop-out (components/game/metrics/PeriodMatrix.astro), a native
 * <dialog>. The button above the Binion box opens it (SituationalSection.svelte: one for a phone, one from md up), and so does a `#period-matrix` link,
 * on arrival or from the page. showModal() traps focus, closes on Escape and gives focus back. Kept out of
 * utils/periodMatrix.ts so the page script does not bundle the row list.
 */
const MATRIX_HASH = '#period-matrix';
const OPENER = '[data-period-matrix-open]';

/** Wire the pop-out once the page has it; a page without one is left alone. */
export function wirePeriodMatrixView(doc: Document, win: Window & typeof globalThis): void {
    const dialog = doc.getElementById(MATRIX_HASH.slice(1)) as HTMLDialogElement | null;
    if (!dialog || typeof dialog.showModal !== 'function') return;
    const show = () => { if (!dialog.open) dialog.showModal(); };
    const fromHash = () => {
        if (win.location.hash !== MATRIX_HASH) {
            // Back, or a link inside the table to another section: that section is behind the pop-out
            if (dialog.open) dialog.close();
            return;
        }
        // behind the pop-out, the page rests at the box it expands
        [...doc.querySelectorAll<HTMLElement>(OPENER)].find((b) => b.getClientRects().length > 0)?.scrollIntoView({ block: 'center' });
        show();
    };
    if (win.location.hash === MATRIX_HASH) fromHash();
    win.addEventListener('hashchange', fromHash);
    // delegated: the opener is inside a hydrating island. A link to the hash already in the address fires no hashchange
    doc.addEventListener('click', (e) => {
        const hit = (e.target as HTMLElement).closest?.(`${OPENER}, a[href="${MATRIX_HASH}"]`);
        if (!hit) return;
        e.preventDefault();
        show();
    });
    dialog.querySelector('[data-period-matrix-close]')?.addEventListener('click', () => dialog.close());
    // a press on the backdrop is a press on the dialog itself: its content fills it
    let pressed = false;
    dialog.addEventListener('pointerdown', (e) => { pressed = e.target === dialog; });
    dialog.addEventListener('click', (e) => { if (pressed && e.target === dialog) dialog.close(); });
    // closed, the address no longer names it, so a reload does not open it again
    dialog.addEventListener('close', () => {
        if (win.location.hash === MATRIX_HASH) win.history.replaceState(win.history.state, '', win.location.pathname + win.location.search);
    });
}
