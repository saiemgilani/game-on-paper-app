// ACC-2026-0377: the chart builder's redraw (reconfigureChart), driven through real Chart.js on a no-op 2D context. A filter
// change redraws the built chart with a new config whose name-label plugin closes over the filtered points; the old code
// assigned `chart.plugins`, which Chart.js never reads, so the first render's labels (every player) kept drawing.
import { describe, expect, it } from 'vitest';
import Chart from 'chart.js/auto';
import { reconfigureChart } from '../src/utils/chartBuilder';

function fakeCanvas() {
    const canvas: any = { width: 400, height: 300, style: {} };
    const state: Record<string | symbol, unknown> = { canvas, measureText: (s: string) => ({ width: String(s).length * 6 }), getLineDash: () => [] };
    canvas.getContext = () => new Proxy(state, { get: (t, k) => (k in t ? t[k] : () => undefined), set: (t, k, v) => ((t[k] = v), true) });
    return canvas;
}

// the component's labels plugin, reduced to what it names: the points it was built for
const labels = (names: string[], drawn: string[][]) => ({ id: 'player-labels', afterDatasetsDraw: () => { drawn.push(names); } });
const config = (names: string[], drawn: string[][]) => ({
    type: 'scatter' as const,
    data: { datasets: [{ data: names.map((_, i) => ({ x: i, y: i })) }] },
    options: { animation: false as const },
    plugins: [labels(names, drawn)],
});

describe('reconfigureChart', () => {
    it("draws the new config's plugins, not the first render's", () => {
        const drawn: string[][] = [];
        const chart = new Chart(fakeCanvas(), config(['RB One', 'QB Two', 'RB Three'], drawn) as any);
        expect(drawn.at(-1)).toEqual(['RB One', 'QB Two', 'RB Three']);

        // the old redraw: chart.plugins is not where Chart.js reads plugins, so the stale labels draw again
        const stale = chart as any;
        const next = config(['RB One', 'RB Three'], drawn);
        stale.data = next.data; stale.plugins = next.plugins; stale.options = next.options; stale.update();
        expect(drawn.at(-1)).toEqual(['RB One', 'QB Two', 'RB Three']);

        reconfigureChart(chart as any, config(['RB One', 'RB Three'], drawn));
        expect(drawn.at(-1)).toEqual(['RB One', 'RB Three']);
        expect(chart.data.datasets[0].data).toHaveLength(2);
        chart.destroy();
    });
});
