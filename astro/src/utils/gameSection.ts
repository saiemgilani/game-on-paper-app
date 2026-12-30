import { jumpToSection } from './sectionJump';

// GamePhoneBlock opens the destination tab during capture, before this change handler.
export function jumpToGameSection(picker: HTMLSelectElement, browser: Pick<Window, 'matchMedia' | 'location'>) {
    const href = picker.value;
    if (href.startsWith('#')) return jumpToSection(picker, browser);
    picker.selectedIndex = 0;
    if (href.startsWith('https://www.espn.com/') || (/^\/(?![\/\\])/.test(href) && !/\p{Cc}/u.test(href))) {
        // Match the desktop links and preserve the browser back stack.
        browser.location.assign(href);
    }
}
