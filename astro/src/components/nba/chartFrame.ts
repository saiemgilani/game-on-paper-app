/**
 * What a chart draw depends on besides its data (blazing's useChartFrame, as a Svelte action):
 * the <svg>'s CSS width (0 until measured; the first measurement applies at once, later ones
 * are debounced), the colour scheme (charts read the resolved theme from CSS, so a flip just
 * redraws), and whether this is the first draw (only that one animates, and not when the Print button caused it). The draw function is
 * the action's parameter: a `$derived.by` draw that reads its inputs before returning the closure
 * changes when they do, and Svelte then calls `update`, which is how a data or mode change
 * reaches the chart (a bare `$derived(closure)` has no dependencies and never updates).
 */
import type { Action } from 'svelte/action';
import { debounce } from '../../nba/debounce';

export const RESIZE_DEBOUNCE_MS = 150;

export type Draw = (svg: SVGSVGElement, width: number, animate: boolean) => (() => void) | void;

export const chartFrame: Action<SVGSVGElement, Draw> = (node, draw) => {
    let current = draw;
    let width = 0;
    let first = true;
    // 'print-export': a closed panel measures 0, and its drawing stays because paper opens it (PrintExportTools.astro)
    const printable = document.querySelector('style[data-print-game]') !== null;
    let cleanup: (() => void) | void;
    const run = () => {
        if (cleanup) cleanup();
        cleanup = undefined;
        if (!width) return;
        // paper can be taken mid-animation: a chart that first draws for the Print button (utils/printPage.ts) draws whole
        cleanup = current(node, width, first && !(printable && node.closest('.print-open')));
        first = false;
    };
    let measured = false;
    const later = debounce((w: number) => { width = w; run(); }, RESIZE_DEBOUNCE_MS);
    const observer = new ResizeObserver(([entry]) => {
        const w = Math.round(entry.contentRect.width);
        if (!measured) {
            measured = true;
            width = w;
            run();
        } else if (w || !printable) later(w);
    });
    observer.observe(node);
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => run();
    query.addEventListener('change', onScheme);
    return {
        update(next: Draw) {
            current = next;
            run();
        },
        destroy() {
            observer.disconnect();
            later.cancel();
            query.removeEventListener('change', onScheme);
            if (cleanup) cleanup();
        },
    };
};
