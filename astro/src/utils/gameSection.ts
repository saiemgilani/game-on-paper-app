// GamePhoneBlock opens the destination tab during capture, before this change handler.
export function jumpToGameSection(picker: HTMLSelectElement, browser: Pick<Window, 'matchMedia' | 'location'>) {
    const href = picker.value;
    // A jump is a command. Allow the same choice again after scrolling away.
    picker.selectedIndex = 0;
    if (href.startsWith('#')) {
        const section = picker.ownerDocument.getElementById(href.slice(1));
        if (!section) return;
        if (section.tabIndex < 0 && !section.hasAttribute('tabindex')) {
            section.tabIndex = -1;
            section.addEventListener('blur', () => section.removeAttribute('tabindex'), { once: true });
        }
        section.focus({ preventScroll: true });
        section.scrollIntoView({ behavior: browser.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    } else if (href.startsWith('https://www.espn.com/') || (/^\/(?![\/\\])/.test(href) && !/\p{Cc}/u.test(href))) {
        // Match the desktop links and preserve the browser back stack.
        browser.location.assign(href);
    }
}
