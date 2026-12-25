<script lang="ts">
    // The shot chart in the view the shared controls picked ('bball-shot-views'): the bins and zones are HexShotChart's own
    // drawing, the makes and misses the game page's, the density its own.
    import { renderDensityChart } from '../../../nba/charts/densityChart';
    import { describeShots, renderGameShotChart, type GameShot } from '../../../nba/charts/gameShotChart';
    import { describeHex, HEX_VIEWBOX, renderHexShotChart, type HexShotChartData } from '../../../nba/charts/hexShotChart';
    import { baselineOf, BIN_SIZES, dot, unpackShots, type PackedShots, type ShotViewState } from '../../../nba/shotViews';
    import type { Draw } from '../chartFrame';
    import ChartSvg from './ChartSvg.svelte';
    let { hex, dots = [], show, title }: { hex: HexShotChartData; dots?: GameShot[] | PackedShots; show: Pick<ShotViewState, 'view' | 'size' | 'vs'>; title: string } = $props();
    const drawsShots = $derived(show.view === 'density' || show.view === 'shots');
    const marks = $derived(Array.isArray(dots) ? dots : unpackShots(dots).map(dot));
    // read every input here, not inside the closure: that is what makes the derived change and Svelte call the action's update
    const draw: Draw = $derived.by(() => {
        const h = hex, xs = marks, { view, size, vs } = show, court = hex.court;
        if (view === 'density') return (svg, width) => renderDensityChart(svg, xs, { width, blur: BIN_SIZES[size].blur, ...(court ? { court } : {}) });
        // a season is hundreds to thousands of marks: the more there are, the smaller each is
        if (view === 'shots') return (svg, width) => renderGameShotChart(svg, xs, { width, r: xs.length > 1500 ? 2 : xs.length > 400 ? 3 : 4.5, ...(court ? { court } : {}) });
        return (svg, width, animate) => renderHexShotChart(svg, h, { width, mode: view === 'zones' ? 'zones' : 'squares', animate, versus: baselineOf(vs) });
    });
</script>

<ChartSvg {draw} viewBox={HEX_VIEWBOX} {title} desc={drawsShots ? describeShots(marks, hex.court) : describeHex(hex, baselineOf(show.vs))} />
{#if show.view === 'shots'}<p class="small text-muted mb-0">Filled circles went in, crosses missed.</p>{/if}
