// @vitest-environment jsdom
// S11, the league small multiples' island: one Chart.js line per team on one y scale and one week axis, and a press opens
// that team against the median of the conference's teams. Chart.js itself is a stub: jsdom has no canvas.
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
import LeagueMultiples from '../src/components/charts/LeagueMultiples.svelte';

const colors = (line: string) => ({ light: { line, median: '#2394fd' }, dark: { line: '#ffffff', median: '#2394fd' } });
const props = {
    title: 'Off EPA/Play', conference: 'SEC', metric: 'off' as const, scale: { min: -0.5, max: 0.75 },
    weeks: [{ x: 1, label: '1' }, { x: 2, label: '2' }, { x: 3, label: 'P1' }],
    median: [{ x: 1, y: 0.1, teams: 4 }],
    teams: ['Alabama', 'Auburn', 'LSU'].map((name, i) => ({ id: String(i), name, logo: `/${i}.png`, colors: colors(`#00000${i}`), games: [{ x: 1, y: 0.2 + i / 10, label: `Week 1 vs Team ${i}, W 7-0` }, { x: 1.5, y: 0.3, label: 'Week 1 at Other, L 0-7' }] })),
};
const listeners = new Set<() => void>();
const flip = () => listeners.forEach((f) => f());
const scheme = { matches: false, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };

beforeEach(() => {
    charts.length = 0;
    scheme.matches = false;
    listeners.clear();
    window.matchMedia = (() => scheme) as any;
    // jsdom has no <dialog> methods
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
});

test('one small chart per team on the shared axes; a press enlarges that team against the median, and closing drops the chart', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(LeagueMultiples, { target, props });
    flushSync();
    expect(charts.map((c) => c.config.data.datasets.map((d: any) => d.label))).toEqual([['Alabama'], ['Auburn'], ['LSU']]);
    for (const { config } of charts) {
        const { x, y } = config.options.scales;
        expect([x.min, x.max, y.min, y.max]).toEqual([0.5, 3.5, -0.5, 0.75]);
        expect(config.options.animation).toBe(false);
    }
    const dialog = target.querySelector('dialog')!;
    target.querySelectorAll<HTMLButtonElement>('#multiples-grid button')[1].click();
    flushSync();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('h2')!.textContent).toBe('Auburn');
    const { data, options } = charts[3].config;
    expect(data.datasets.map((d: any) => [d.label, d.data])).toEqual([['Auburn', props.teams[1].games], ['SEC median', props.median]]);
    expect([options.scales.y.min, options.scales.y.max]).toEqual([-0.5, 0.75]);
    const { label } = options.plugins.tooltip.callbacks;
    expect(label({ datasetIndex: 0, dataIndex: 0, parsed: { y: 0.3 } })).toBe('Week 1 vs Team 1, W 7-0: 0.30');
    expect(label({ datasetIndex: 1, dataIndex: 0, parsed: { y: 0.1 } })).toBe('SEC median: 0.10 (4 teams)');
    // the large chart's numbers, for a screen reader: both games of week 1 against its one median
    expect([...dialog.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent))).toEqual([['Week 1 vs Team 1, W 7-0', '0.30', '0.10'], ['Week 1 at Other, L 0-7', '0.30', '0.10']]);
    dialog.querySelector<HTMLButtonElement>('.btn-close')!.click();
    flushSync();
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector('canvas')).toBeNull();
    expect(charts.map((c) => c.destroyed)).toEqual([false, false, false, true]);
    unmount(app);
});

test('the theme flipping redraws every chart in its other color; no median means none drawn, and the sheet says so', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(LeagueMultiples, { target, props: { ...props, median: [] } });
    flushSync();
    expect(charts.map((c) => c.config.data.datasets[0].borderColor)).toEqual(['#000000', '#000001', '#000002']);
    scheme.matches = true;
    flip();
    flushSync();
    expect(charts.slice(0, 3).every((c) => c.destroyed)).toBe(true);
    expect(charts.slice(3).map((c) => c.config.data.datasets[0].borderColor)).toEqual(['#ffffff', '#ffffff', '#ffffff']);
    target.querySelector<HTMLButtonElement>('#multiples-grid button')!.click();
    flushSync();
    expect(charts.at(-1)!.config.data.datasets).toHaveLength(1);
    expect(target.querySelector('dialog')!.textContent).toContain('No median: no week had three of these teams playing.');
    // gone with the island: no chart and no theme listener outlives it
    expect(listeners.size).toBe(1);
    unmount(app);
    expect(listeners.size).toBe(0);
    expect(charts.every((c) => c.destroyed)).toBe(true);
});

test('a press on the backdrop closes the sheet; a press inside it does not', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(LeagueMultiples, { target, props });
    flushSync();
    const dialog = target.querySelector('dialog')!;
    target.querySelector<HTMLButtonElement>('#multiples-grid button')!.click();
    flushSync();
    dialog.querySelector('.modal-body')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(dialog.open).toBe(true);
    // the dialog has no padding, so a press that lands on the element itself is on its backdrop
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector('canvas')).toBeNull();
    unmount(app);
});

test('good is up in every view: the defensive axis is flipped, small and large, and says so; the net view compares with zero', () => {
    const note = "NOTE: y-axis is flipped to ensure 'good' performances are towards the top and 'bad' performances are towards the bottom.";
    const zero = 'Zero is the line to compare with: above it, the team gained more EPA/play than it allowed.';
    for (const [metric, reverse] of [['off', false], ['def', true], ['margin', false]] as const) {
        charts.length = 0;
        const target = document.body.appendChild(document.createElement('div'));
        const app = mount(LeagueMultiples, { target, props: { ...props, metric, median: metric === 'margin' ? [] : props.median } });
        flushSync();
        target.querySelector<HTMLButtonElement>('#multiples-grid button')!.click();
        flushSync();
        expect(charts.map((c) => c.config.options.scales.y.reverse), metric).toEqual([reverse, reverse, reverse, reverse]);
        const dialog = target.querySelector('dialog')!;
        expect(dialog.textContent!.includes(note), metric).toBe(metric === 'def');
        expect(dialog.textContent!.includes(zero), metric).toBe(metric === 'margin');
        expect(dialog.textContent, metric).not.toContain('No median');
        expect(charts[3].config.data.datasets.map((d: any) => d.label), metric).toEqual(metric === 'margin' ? ['Alabama'] : ['Alabama', 'SEC median']);
        expect(dialog.querySelectorAll('thead th'), metric).toHaveLength(metric === 'margin' ? 2 : 3);
        unmount(app);
    }
});
