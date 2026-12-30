/** In-page section pickers are commands, not a record of the current scroll position. */
export function jumpToSection(picker: HTMLSelectElement, browser: Pick<Window, 'matchMedia'>) {
    const option = picker.selectedOptions[0];
    const href = picker.value;
    picker.selectedIndex = 0;
    if (!href.startsWith('#') || option?.disabled || option?.hidden) return;
    const section = picker.ownerDocument.getElementById(href.slice(1));
    if (!section || section.closest('[hidden]')) return;
    if (section.tabIndex < 0 && !section.hasAttribute('tabindex')) {
        section.tabIndex = -1;
        section.addEventListener('blur', () => section.removeAttribute('tabindex'), { once: true });
    }
    section.focus({ preventScroll: true });
    section.scrollIntoView({ behavior: browser.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}
