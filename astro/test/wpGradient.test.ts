// The WP chart's team-colour fill (GradientFillLineController, src/resources/chart.ts), driven through real Chart.js layout on
// a recording 2D context that rejects a non-finite gradient offset the way Chrome does. The series are real charted plays:
// Boise State at Colorado State, 2026 (fixtures/README.md: wp-plays-cfb-401860911.json), the page that logged
// "addColorStop ... non-finite" in production. Its market-aware lens never puts CSU above 50%; its score-only lens does.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import Chart from 'chart.js/auto';
import { BasicPlatform, LineController } from 'chart.js';
import { GradientFillLineController, wpGradientColors, zeroLineOffset } from '../src/resources/chart';

GradientFillLineController.id = 'GradientFillLineController';
GradientFillLineController.defaults = LineController.defaults;
Chart.register(GradientFillLineController);

interface Fixture {
    home: { id: string; winner: boolean };
    plays: { pos_team: number | string; winProbability: { before: number }; home_wp_before_naive: number }[];
}
const game: Fixture = JSON.parse(readFileSync(new URL('./fixtures/wp-plays-cfb-401860911.json', import.meta.url), 'utf8'));

// WinProbabilityChart's series: home WP per charted play on [-1, 1] (translateWP), then the final's settled point
const translateWP = (wp: number) => wp * 2 - 1;
const settled = game.home.winner ? 1 : -1;
const modelLens = [...game.plays.map((p) => translateWP(String(p.pos_team) === game.home.id ? p.winProbability.before : 1 - p.winProbability.before)), settled];
const naiveLens = [...game.plays.map((p) => translateWP(p.home_wp_before_naive)), settled];

const HOME = { r: 30, g: 77, b: 43 };
const AWAY = { r: 0, g: 51, b: 160 };
const rgba = (c: typeof HOME, a: number) => [c.r, c.g, c.b, a];
const parse = (s: string) => s.match(/[\d.]+/g)!.map(Number);

class FakeGradient {
    readonly [Symbol.toStringTag] = 'CanvasGradient';
    stops: [number, string][] = [];
    constructor(readonly y0: number, readonly y1: number) {}
    addColorStop(offset: number, colour: string) {
        if (!Number.isFinite(offset)) throw new TypeError("Failed to execute 'addColorStop' on 'CanvasGradient': The provided double value is non-finite.");
        if (offset < 0 || offset > 1) throw new RangeError(`offset ${offset} outside [0, 1]`);
        this.stops.push([offset, colour.replace(/\s+/g, '')]);
    }
    // the colour the gradient paints at a canvas y: the last stop at or before it (two stops at one offset are a hard split)
    at(y: number): string {
        const t = Math.min(Math.max((y - this.y0) / (this.y1 - this.y0), 0), 1);
        return (this.stops.filter(([o]) => o <= t).at(-1) ?? this.stops[0])[1];
    }
}

// a 2D context: no-op drawing, measureText by length, gradients recorded
function fakeCanvas(width: number, height: number) {
    const canvas: any = { width, height, style: {} };
    const state: Record<string | symbol, unknown> = {
        canvas,
        measureText: (s: string) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
            if (![x0, y0, x1, y1].every(Number.isFinite)) throw new TypeError("Failed to execute 'createLinearGradient': The provided double value is non-finite.");
            return new FakeGradient(y0, y1);
        },
        getLineDash: () => [],
    };
    const ctx = new Proxy(state, { get: (t, k) => (k in t ? t[k] : () => undefined), set: (t, k, v) => ((t[k] = v), true) });
    canvas.getContext = () => ctx;
    return canvas;
}

// WinProbabilityChart's dataset and y axis (home colour above the 50% line, away below), without the DOM-only plugins. The
// colour carrier is the component's own (wpGradientColors); the rest is copied from generateChart() in
// WinProbabilityChart.svelte, which builds it inline beside DOM reads (theme, logos, viewport). Drift risk: if the component
// changes the WP dataset's fill/scale options (suggestedMin/Max, a second y axis), change them here too.
// `animation` on runs Chart.js's reset() of a new controller, the path the page threw through (new Chart -> update -> reset).
// Without a DOM Chart.js picks BasicPlatform, whose updateConfig forces animation off, so an animated chart gets a platform
// that keeps it (its frames run synchronously here, since there is no requestAnimationFrame).
class AnimatedPlatform extends BasicPlatform { updateConfig() {} }
function wpChart(width: number, height: number, data: number[], animation: false | { duration: number } = false) {
    return new Chart(fakeCanvas(width, height), {
        type: 'GradientFillLineController' as any,
        ...(animation ? { platform: AnimatedPlatform } : {}),
        data: {
            labels: data.map((_, i) => i),
            datasets: [{ fill: true, tension: 0, pointRadius: 0, borderWidth: 3, data, ...wpGradientColors(HOME, AWAY) } as any],
        },
        options: {
            responsive: false,
            animation,
            scales: { y: { suggestedMax: 1.0, suggestedMin: -1.0, ticks: { stepSize: 0.5 } }, x: { title: { display: true, text: 'Play Number' } } },
            plugins: { legend: { display: false } },
        },
    });
}

// the fill and the line split at the chart's 50% line: home colour just above it, away just below
function expectSplitAtFifty(chart: Chart) {
    const y = chart.scales.y;
    const zero = y.getPixelForValue(0);
    const ds = chart.data.datasets[0] as any;
    for (const [g, alpha] of [[ds.borderColor, 1], [ds.backgroundColor, 0.5]] as const) {
        expect(g).toBeInstanceOf(FakeGradient);
        expect(parse(g.at(zero - 2))).toEqual(rgba(HOME, alpha));
        expect(parse(g.at(zero + 2))).toEqual(rgba(AWAY, alpha));
    }
}

describe('zeroLineOffset', () => {
    it('places the 50% line between the scale ends, clamped to the gradient', () => {
        expect(zeroLineOffset(10, 110, 210)).toBe(0.5);
        expect(zeroLineOffset(10, 300, 210)).toBe(1);
        expect(zeroLineOffset(10, -5, 210)).toBe(0);
    });
    it('has no offset while the scale has no height (the 0/0 that addColorStop rejected)', () => {
        expect(zeroLineOffset(18, 18, 18)).toBeNull();
        expect(zeroLineOffset(10, NaN, 210)).toBeNull();
    });
});

describe('WP chart team-colour gradient (401860911)', () => {
    it('the real series: the market-aware lens stays on the away side, the score-only lens crosses 50%', () => {
        expect(Math.max(...modelLens.slice(0, -1))).toBeLessThan(0);
        expect(Math.max(...naiveLens)).toBeGreaterThan(0);
    });

    it('builds on a canvas too small to have a plot area (no non-finite stop), and colours once it has one', () => {
        // 36x18: the size Chrome threw at -- the x axis takes the whole height, so the y scale's top, bottom and 50% pixel coincide
        let chart!: Chart;
        expect(() => { chart = wpChart(36, 18, modelLens); }).not.toThrow();
        expect(chart.scales.y.bottom - chart.scales.y.top).toBe(0);
        // nothing is drawn yet: a plain team colour, not the Colors plugin's default blue
        expect(parse((chart.data.datasets[0] as any).backgroundColor)).toEqual(rgba(AWAY, 0.5));
        chart.resize(600, 300);
        expectSplitAtFifty(chart);
        chart.destroy();
    });

    it('survives the reset() path with animation on (new Chart -> update -> reset -> _update), at no plot area and with one', () => {
        const modes: string[] = [];
        const original = GradientFillLineController.prototype.update;
        const spy = vi.spyOn(GradientFillLineController.prototype, 'update').mockImplementation(function (this: GradientFillLineController, mode) {
            modes.push(mode);
            return original.call(this, mode);
        });
        vi.stubGlobal('window', {}); // the animator schedules frames with requestAnimFrame.call(window, ...)
        try {
            let chart!: Chart;
            expect(() => { chart = wpChart(36, 18, modelLens, { duration: 1 }); }).not.toThrow();
            expect(modes).toContain('reset');
            chart.resize(600, 300);
            expectSplitAtFifty(chart);
            chart.destroy();
        } finally {
            spy.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('builds when every point sits on 50% (an all-zero series, which put the data top, bottom and 50% pixel on one row)', () => {
        let chart!: Chart;
        expect(() => { chart = wpChart(800, 400, modelLens.map(() => 0)); }).not.toThrow();
        expectSplitAtFifty(chart);
        chart.destroy();
    });

    it('builds with a NaN in the series (the old max/min pixels went NaN)', () => {
        let chart!: Chart;
        expect(() => { chart = wpChart(800, 400, modelLens.map((v, i) => (i === 10 ? NaN : v))); }).not.toThrow();
        expectSplitAtFifty(chart);
        chart.destroy();
    });

    it('recomputes the split after a resize, so it stays on the 50% line', () => {
        const chart = wpChart(400, 200, naiveLens);
        expectSplitAtFifty(chart);
        chart.resize(1200, 600);
        expectSplitAtFifty(chart);
        chart.destroy();
    });

    it('recolours on a lens switch: the score-only lens shows CSU above 50% in its colour, not the market lens\'s solid fill', () => {
        const chart = wpChart(600, 300, modelLens);
        // WinProbabilityChart's setLens: replace the data, keep the settled point, update
        chart.data.datasets[0].data = naiveLens;
        chart.update();
        expectSplitAtFifty(chart);
        chart.destroy();
    });
});
