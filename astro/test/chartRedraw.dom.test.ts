// @vitest-environment jsdom
// ACC-2026-0645: a live game page redraws the Win Probability and Expected Points charts with each new play, and a theme
// change does too. Chart.js's destroy() leaves the canvas a width of 300, and the next chart took its shape from that: more
// than twice as tall as it should be. Through the page's own client entry and the real Chart.js, on a real game's plays.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import client from '@astrojs/svelte/client.js';
import Chart from 'chart.js/auto';
import { flushSync } from 'svelte';
import { beforeAll, expect, test, vi } from 'vitest';
import ExpectedPointsChart from '../src/components/charts/ExpectedPointsChart.svelte';
import WinProbabilityChart from '../src/components/charts/WinProbabilityChart.svelte';
import { liveAt } from './helpers/liveGame';

// by path: jsdom's URL is not the one readFileSync takes, which loadGzJson needs
const final = JSON.parse(gunzipSync(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/game-401873094-nfl.json.gz'))).toString());
const themeFlips: (() => void)[] = [];

beforeAll(() => {
    window.matchMedia = (() => ({ matches: false, addEventListener: (_: string, fn: () => void) => themeFlips.push(fn), removeEventListener() {} })) as any;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
        const ctx: Record<string | symbol, unknown> = { canvas: this, font: '', measureText: () => ({ width: 10, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 1 }), createLinearGradient: () => ({ addColorStop() {} }) };
        return new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : () => {}) });
    } as any;
    // jsdom lays nothing out: a canvas whose height is `auto` is 680 wide and, by the markup's 2 / 1, 340 tall
    const computed = window.getComputedStyle.bind(window);
    window.getComputedStyle = ((el: Element, pseudo?: string) => {
        const style = computed(el, pseudo);
        if (!(el instanceof HTMLCanvasElement)) return style;
        const used: Record<string, string> = { width: '680px', height: el.style.height === 'auto' ? '340px' : el.style.height };
        return new Proxy(style, { get: (t, k) => (k === 'getPropertyValue' ? (p: string) => used[p] ?? t.getPropertyValue(p) : used[k as string] ?? Reflect.get(t, k)) });
    }) as typeof window.getComputedStyle;
});

const wpProps = (at: number) => {
    const g = liveAt(final, at);
    const side = (homeAway: string) => g.header.competitions[0].competitors.find((c: any) => c.homeAway === homeAway);
    return { id: g.gameId, homeComp: side('home'), awayComp: side('away'), gameStatus: g.header.competitions[0].status, homeTeamSpread: g.homeTeamSpread, overUnder: g.overUnder, plays: g.plays, percentiles: [], gei: g.gei };
};
const epProps = (at: number) => ({ id: final.gameId, plays: liveAt(final, at).plays, homeTeam: final.teamInfo.home, awayTeam: final.teamInfo.away });

test.each([
    ['wpChart', WinProbabilityChart, wpProps],
    ['epChart', ExpectedPointsChart, epProps],
] as const)('%s keeps its 2:1 shape when new plays or a theme change redraw it', async (id, component, props) => {
    themeFlips.length = 0;
    const island = document.body.appendChild(document.createElement('astro-island'));
    island.setAttribute('ssr', '');
    let last: Chart | undefined;
    /** the chart drawn after `act`, once it has replaced the one before */
    const drawn = async (act: () => unknown) => {
        await act();
        flushSync();
        await vi.waitFor(() => { const now = Chart.getChart(id); expect(now).toBeDefined(); expect(now).not.toBe(last); last = now; });
        return last!;
    };
    const render = (at: number) => () => client(island)(component as any, props(at), {}, { client: 'only' });

    const first = await drawn(render(80));
    const points = first.data.datasets[0].data.length;
    expect(first.aspectRatio).toBe(2);

    const refreshed = await drawn(render(90));
    expect(refreshed.data.datasets[0].data.length).toBeGreaterThan(points);
    expect(refreshed.aspectRatio).toBe(2);

    expect((await drawn(() => themeFlips.forEach((flip) => flip()))).aspectRatio).toBe(2);
    expect((await drawn(render(95))).aspectRatio).toBe(2);

    island.dispatchEvent(new Event('astro:unmount'));
    island.remove();
});

test.each([['/game/1', 'cfb-wp-naive-lens'], ['/nfl/game/1', 'nfl-wp-naive-lens'], ['/preview/nfl/game/1', 'nfl-wp-naive-lens'], ['/mbb/game/1', 'bball-wp-lenses']])('the lens row on %s names the flag %s', async (path, flag) => {
    history.replaceState(null, '', path);
    const island = document.body.appendChild(document.createElement('astro-island'));
    island.setAttribute('ssr', '');
    await client(island)(WinProbabilityChart as any, { ...wpProps(80), lenses: [{ key: 'model', label: 'Our model' }] }, {}, { client: 'only' });
    flushSync();
    expect(island.querySelector('[aria-label="Win probability lens"]')?.getAttribute('data-flag')).toBe(flag);
    island.dispatchEvent(new Event('astro:unmount'));
    island.remove();
    history.replaceState(null, '', '/');
});
