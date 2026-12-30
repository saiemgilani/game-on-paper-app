/**
 * What the Print button does before the dialog opens. A basketball game's shot charts draw once scrolled to, which a
 * closed panel never is: hold those panels open, bring each chart into view, wait for its drawing, then print.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** how long to wait for charts to load, and then for them to finish drawing (their first draw takes 600 ms) */
export const LOAD_MS = 6000;
export const DRAW_MS = 1500;
/** Safari on iOS opens its print sheet a second or two after print() returns (4 on a busy phone): the button stays off
 * meanwhile, since a second print() makes it ask whether the site may print. No longer than this: a reader who refused
 * may want it after all */
export const START_MS = 2500;
/** a resized chart redraws after chartFrame.ts's 150 ms debounce */
const REOPEN_MS = 250;

const withChart = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.querySelector('.nba-chart'));
// a loaded chart that is empty, or that d3 is still growing or fading in (it keeps __transition on a node until then)
const drawing = () => [...document.querySelectorAll('astro-island:not([ssr]) .nba-chart')]
    .some((svg) => !svg.querySelector('g') || [...svg.querySelectorAll('*')].some((n) => '__transition' in n));

export async function printPage(): Promise<void> {
    // the browser's own print, used while this waits, is the one the reader wants: no second dialog after it
    let printed = false;
    const onPrint = () => { printed = true; };
    window.addEventListener('beforeprint', onPrint);
    // a class of its own (PrintExportTools.astro), not Bootstrap's `show`: a panel the reader opens or closes meanwhile
    // stays as they left it, and one caught halfway is held open too
    const panels = withChart('.panel > .collapse, .panel > .collapsing');
    const shut = panels.some((p) => !p.matches('.collapse.show'));
    // the print is over, or the reader moved on without one
    let over = false;
    const close = () => {
        over = true;
        window.removeEventListener('afterprint', close);
        window.removeEventListener('click', close, true);
        panels.forEach((p) => p.classList.remove('print-open'));
    };
    window.addEventListener('afterprint', close);
    let done = false;
    try {
        panels.forEach((p) => p.classList.add('print-open'));
        const waiting = withChart('astro-island[ssr]');
        if (waiting.length > 0) {
            const { scrollY: top, scrollX: left } = window;
            const until = Date.now() + LOAD_MS;
            try {
                for (const el of waiting) {
                    if (printed || over || Date.now() >= until) break;
                    if (!el.isConnected || !el.hasAttribute('ssr')) continue;
                    if (el.getAttribute('client') === 'visible') (el.firstElementChild ?? el).scrollIntoView({ behavior: 'instant', block: 'center' });
                    while (el.isConnected && el.hasAttribute('ssr') && Date.now() < until && !printed && !over) await sleep(50);
                }
            } finally {
                window.scrollTo({ top, left, behavior: 'instant' });
            }
        }
        if (shut) await sleep(REOPEN_MS);
        for (const until = Date.now() + DRAW_MS; drawing() && Date.now() < until && !printed;) await sleep(50);
        if (!printed && !over) {
            window.print();
            for (const until = Date.now() + START_MS; !printed && !over && Date.now() < until;) await sleep(50);
        }
        done = true;
    } finally {
        window.removeEventListener('beforeprint', onPrint);
        // Safari on iOS returns from print() at once and lays the page out seconds later, or whenever the reader answers
        // its "blocked from automatically printing" question: hold the panels until afterprint, or until the next tap on
        // the page if they say no. A desktop browser is over by now
        if (!done) close();
        else if (!over) window.addEventListener('click', close, true);
    }
}
