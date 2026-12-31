/** 'easy-read' in the browser (components/EasyReadHead.astro has the rules and says why). */

/** The rule in EasyReadHead.astro, without its .is-open. */
export const NOTES = ':is(p.text-muted, [data-clamp]):not(details *, footer *, dialog *, astro-island *, [role], [aria-live], [data-warn], [data-story-partial], [id]:not([id$="-lead"], [id$="-note"], [id$="-provenance"], [id$="-key"]))';

/** Whether there is more of `el` past its right edge; a pixel of rounding is not. */
export const hasMoreRight = (el: Pick<Element, 'scrollLeft' | 'clientWidth' | 'scrollWidth'>): boolean => el.scrollLeft + el.clientWidth < el.scrollWidth - 1;

/** The color a note is read on: More covers the end of its second line with it. */
function behind(note: HTMLElement): string {
    const win = note.ownerDocument.defaultView!;
    for (let el: HTMLElement | null = note; el; el = el.parentElement) {
        const color = win.getComputedStyle(el).backgroundColor;
        if (color && color !== 'transparent' && !/^rgba\(.*, 0\)$/.test(color)) return color;
    }
    return 'Canvas';
}

/** Give a note cut at two lines its More button; one that fits, or that already has one, is left alone. */
export function addMore(note: HTMLElement): void {
    if (note.querySelector(':scope > .note-more') || note.scrollHeight <= note.clientHeight + 1) return;
    const button = note.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'note-more p-0';
    button.textContent = 'More';
    button.addEventListener('click', () => { note.classList.add('is-open'); note.tabIndex = -1; note.focus({ preventScroll: true }); });
    button.style.setProperty('--note-bg', behind(note));
    note.appendChild(button);
}

export function initEasyRead(doc: Document, win: Window & typeof globalThis): void {
    const notes = [...doc.querySelectorAll<HTMLElement>(NOTES)];
    const tables = [...doc.querySelectorAll<HTMLElement>('div.table-responsive')];
    const fade = (t: HTMLElement) => t.classList.toggle('more-right', hasMoreRight(t));
    // a panel opened later, a rotated phone: each changes a size, and a closed panel's note has none
    const seen = new win.ResizeObserver((entries) => {
        for (const { target } of entries) {
            const el = target as HTMLElement;
            if (el.classList.contains('table-responsive')) fade(el);
            else if (win.getComputedStyle(el).webkitLineClamp === '2') addMore(el);
        }
    });
    for (const el of [...notes, ...tables]) seen.observe(el);
    for (const t of tables) t.addEventListener('scroll', () => fade(t), { passive: true });
}
