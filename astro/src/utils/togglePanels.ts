/**
 * Every panel on a page opened or closed at once ('panel-toggle-all', ACC-2026-0109; components/PanelToggleAll.astro). A panel is the
 * [show/hide] link in a GenericPanel or TeamPanel heading and the body it names; the header menu and the expandable table rows use
 * Bootstrap's collapse too and are left alone.
 *
 * The classes are set directly instead of through Bootstrap's API: fifteen panels sliding at once would move the page under the reader
 * for a third of a second. Bootstrap reads the same classes on its next toggle, so a panel's own link keeps working.
 */
const LINKS = '.panel-group .toggle-link[data-bs-toggle="collapse"][href^="#"]';

/** Bootstrap's two ends of a slide; the button's label reads the panels on the same two */
export const ENDS = ['shown.bs.collapse', 'hidden.bs.collapse'] as const;

interface PagePanel { link: HTMLElement; body: HTMLElement; group: HTMLElement }

function pagePanels(doc: Document): PagePanel[] {
    return [...doc.querySelectorAll<HTMLElement>(LINKS)].flatMap((link) => {
        const body = doc.getElementById(link.getAttribute('href')!.slice(1)), group = link.closest<HTMLElement>('.panel-group');
        return body && group ? [{ link, body, group }] : [];
    });
}

/** Run once when a sliding panel's own transition has ended, whichever way it was going. */
function settle(body: HTMLElement, then: () => void): void {
    const done = (e: Event) => {
        if (e.target !== body) return; // a table row inside it, expanding
        for (const type of ENDS) body.removeEventListener(type, done);
        then();
    };
    for (const type of ENDS) body.addEventListener(type, done);
}

/** Whether a page's panels are all open: what the control does next is the opposite. A page with no panel has nothing to do (null). */
export function allPanelsOpen(doc: Document): boolean | null {
    const panels = pagePanels(doc);
    return panels.length ? panels.every((p) => p.body.classList.contains('show')) : null;
}

/**
 * Open or close every panel, and keep the panel the reader is in under their eyes: the topmost one on screen below the stuck
 * section nav keeps its place, or, when its heading had already scrolled past, comes to rest just under the nav.
 */
export function setAllPanels(doc: Document, open: boolean, stuck = 0): void {
    const panels = pagePanels(doc);
    // by place, not by order in the HTML: the phone layout moves whole sections, and its tabs hide some (a hidden panel has no height)
    const onScreen = panels.map(({ group }) => ({ group, box: group.getBoundingClientRect() }))
        .filter(({ box }) => box.bottom > box.top && box.bottom > stuck).sort((a, b) => a.box.top - b.box.top)[0];
    for (const { link, body } of panels) {
        // a panel its own link is still sliding ends in the state it was sliding to: set it again once it has
        if (body.classList.contains('collapsing')) settle(body, () => body.classList.toggle('show', open));
        body.classList.toggle('show', open);
        link.classList.toggle('collapsed', !open);
        link.setAttribute('aria-expanded', String(open));
    }
    if (!onScreen) return;
    const { group, box } = onScreen;
    const moved = group.getBoundingClientRect().top - (open ? box.top : Math.max(box.top, stuck));
    if (Math.abs(moved) >= 1) doc.defaultView?.scrollBy({ top: moved, behavior: 'instant' });
}
