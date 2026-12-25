/**
 * What the Print button does before the dialog opens. A basketball game's shot charts draw once scrolled to, which a
 * closed panel never is: hold those panels open, bring each chart into view, wait for its drawing, then print.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** how long to wait for charts to load, and then for them to finish drawing (their first draw takes 600 ms) */
export const LOAD_MS = 6000;
export const DRAW_MS = 1500;
/** how long the panels are held open for a print that has not started when window.print() returns (Safari on iOS) */
export const HOLD_MS = 10_000;
/** a resized chart redraws after chartFrame.ts's 150 ms debounce */
const REOPEN_MS = 250;

const withChart = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.querySelector('.nba-chart'));
// a loaded chart that is empty, or that d3 is still growing or fading in (it keeps __transition on a node until then)
const drawing = () => [...document.querySelectorAll('astro-island:not([ssr]) .nba-chart')]
    .some((svg) => !svg.querySelector('g') || [...svg.querySelectorAll('*')].some((n) => '__transition' in n));

/** closes the panels a print is still holding open, if any */
let release = () => {};

export async function printPage(): Promise<void> {
    release();
    // the browser's own print, used while this waits, is the one the reader wants: no second dialog after it
    let printed = false;
    const onPrint = () => { printed = true; };
    window.addEventListener('beforeprint', onPrint);
    // a class of its own (PrintExportTools.astro), not Bootstrap's `show`: a panel the reader opens or closes meanwhile
    // stays as they left it, and one caught halfway is held open too
    const panels = withChart('.panel > .collapse, .panel > .collapsing');
    const shut = panels.some((p) => !p.matches('.collapse.show'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
        clearTimeout(timer);
        window.removeEventListener('afterprint', close);
        panels.forEach((p) => p.classList.remove('print-open'));
    };
    let late = false;
    try {
        panels.forEach((p) => p.classList.add('print-open'));
        const waiting = withChart('astro-island[ssr]');
        if (waiting.length > 0) {
            const y = window.scrollY;
            const until = Date.now() + LOAD_MS;
            for (const el of waiting) {
                if (el.getAttribute('client') === 'visible') (el.firstElementChild ?? el).scrollIntoView({ behavior: 'instant', block: 'center' });
                while (el.hasAttribute('ssr') && Date.now() < until && !printed) await sleep(50);
            }
            window.scrollTo({ top: y, behavior: 'instant' });
        }
        if (shut) await sleep(REOPEN_MS);
        for (const until = Date.now() + DRAW_MS; drawing() && Date.now() < until && !printed;) await sleep(50);
        if (!printed) {
            window.print();
            // Safari on iOS returns at once and lays the page out a second or two later: hold the panels until then
            late = !printed;
        }
    } finally {
        window.removeEventListener('beforeprint', onPrint);
        if (late) {
            window.addEventListener('afterprint', close);
            timer = setTimeout(close, HOLD_MS);
            release = close;
        } else close();
    }
}
