// @vitest-environment jsdom
// S10, the Movement chart on /rankings ('rankings-analytics'): No. 1 at the top, a gap where a team was unranked, each team's
// short name after its last point. Chart.js itself is a stub: jsdom has no canvas.
import { flushSync, mount, unmount } from 'svelte';
import { beforeEach, expect, test, vi } from 'vitest';

const charts = vi.hoisted(() => [] as { config: any; destroyed: boolean }[]);
vi.mock('chart.js/auto', () => ({
    default: class {
        entry: { config: any; destroyed: boolean };
        constructor(_canvas: unknown, config: unknown) { this.entry = { config, destroyed: false }; charts.push(this.entry); }
        destroy() { this.entry.destroyed = true; }
    },
}));
import PollBumpChart from '../src/components/charts/PollBumpChart.svelte';

const props = {
    poll: 'AP',
    weeks: [{ tick: 'Pre', name: 'Preseason' }, { tick: '3', name: 'Week 3' }, { tick: 'Final', name: 'Final' }],
    lines: [
        { name: 'Georgia Tech', abbr: 'GT', ranks: [12, null, 4] },
        { name: 'Utah', abbr: 'UTAH', ranks: [1, 2, 4] },
        { name: 'Army', abbr: 'ARMY', ranks: [null, 25, null] },
    ],
};
const listeners: [string, () => void][] = [];
const scheme = {
    matches: false,
    addEventListener: (type: string, f: () => void) => { listeners.push([type, f]); },
    removeEventListener: (type: string, f: () => void) => { const i = listeners.findIndex(([t, g]) => t === type && g === f); if (i >= 0) listeners.splice(i, 1); },
};
beforeEach(() => {
    charts.length = listeners.length = 0;
    scheme.matches = false;
    window.matchMedia = (() => scheme) as any;
});
const draw = () => { const app = mount(PollBumpChart, { target: document.body.appendChild(document.createElement('div')), props }); flushSync(); return app; };

test('a line a team, broken where it was unranked, on an axis with No. 1 at the top', () => {
    const app = draw();
    const { data, options } = charts[0].config;
    expect(data.labels).toEqual(['Pre', '3', 'Final']);
    expect(data.datasets.map((d: any) => [d.label, d.data, d.spanGaps])).toEqual(props.lines.map((l) => [l.name, l.ranks, false]));
    expect(data.datasets.every((d: any) => d.pointRadius > 0)).toBe(true); // one ranked week alone is a point, not nothing
    expect(new Set(data.datasets.map((d: any) => d.borderColor)).size).toBe(3);
    const { y } = options.scales;
    expect([y.reverse, y.min, y.max, y.title.text]).toEqual([true, 0.5, 25.5, 'AP Rank']);
    const axis = { ticks: [] as { value: number }[] };
    y.afterBuildTicks(axis);
    expect(axis.ticks.map((t) => t.value)).toEqual([1, 5, 10, 15, 20, 25]);
    const { title, label } = options.plugins.tooltip.callbacks;
    expect([title([{ dataIndex: 0 }]), title([]), label({ dataset: { label: 'Utah' }, parsed: { y: 2 } })]).toEqual(['Preseason', '', 'Utah: No. 2']);
    // the tooltip lists that week's teams best rank first, whatever order the lines are in
    expect([12, 1, 4].map((r) => ({ parsed: { y: r } })).sort(options.plugins.tooltip.itemSort).map((i) => i.parsed.y)).toEqual([1, 4, 12]);
    unmount(app);
    expect(charts[0].destroyed).toBe(true);
});

test("each team's short name sits after its last ranked week; two tied there do not overlap; a hidden line has none", () => {
    const app = draw();
    const drawn: [string, number, number][] = [];
    const ctx = { save() {}, restore() {}, fillText: (t: string, x: number, y: number) => drawn.push([t, x, y]) };
    const chart = (hidden: number[]) => ({ ctx, isDatasetVisible: (i: number) => !hidden.includes(i), getDatasetMeta: (i: number) => ({ data: props.lines[i].ranks.map((r, w) => ({ x: w * 100, y: (r ?? 0) * 10 })) }) });
    const [plugin] = charts[0].config.plugins;
    plugin.afterDatasetsDraw(chart([]));
    expect(drawn).toEqual([['GT', 208, 40], ['UTAH', 208, 53], ['ARMY', 108, 250]]);
    drawn.length = 0;
    plugin.afterDatasetsDraw(chart([0]));
    expect(drawn).toEqual([['UTAH', 208, 40], ['ARMY', 108, 250]]);
    unmount(app);
});

test('the theme flipping redraws it in the other palette, until it unmounts', () => {
    const app = draw();
    expect(listeners.map(([type]) => type)).toEqual(['change']);
    scheme.matches = true;
    listeners[0][1]();
    flushSync();
    expect(charts.map((c) => c.destroyed)).toEqual([true, false]);
    expect(charts[1].config.data.datasets[0].borderColor).not.toBe(charts[0].config.data.datasets[0].borderColor);
    unmount(app);
    flushSync();
    expect(listeners).toEqual([]);
});
