<script lang="ts">
    // BB-G16: every team's square chart, small multiples. One key for the page; each chart links to its team's full chart.
    // The player compare page draws its players with it too: one size scale (`cap`) is what makes the charts comparable.
    import { select } from 'd3-selection';
    import type { Court } from '../../basketball/config';
    import { COURT_VIEWBOX } from '../../nba/charts/court';
    import { MIN_DRAWN_ATTEMPTS, renderSquareMultiple, type SquareCell } from '../../nba/charts/hexShotChart';
    import { chartTheme, drawDiffLegend, SHRINK_NOTE, setViewBox } from '../../nba/charts/theme';
    import { fmtInt, fmtPct } from '../../nba/format';
    import type { Draw } from './chartFrame';
    import ChartSvg from './charts/ChartSvg.svelte';

    interface SmallTeam { id: number; tricode: string; name: string; href: string | null; attempts: number; fgPct: number | null; cells: SquareCell[] | null; /** the chart's accessible name; default the team's */ title?: string; note?: string; court?: Court }
    interface Props { teams: SmallTeam[]; side: number; cap: number; court?: Court; id?: string; row?: string; col?: string }
    let { teams, side, cap, court, id = 'league-shots', row = 'row row-cols-2 row-cols-md-3 row-cols-xl-5 g-3', col = 'col' }: Props = $props();

    const drawKey: Draw = (svg, width) => {
        const g = select(svg).append('g').attr('transform', 'translate(0,4)');
        const used = drawDiffLegend(g, 0, 0, width, chartTheme(svg), [SHRINK_NOTE, `square size: attempts, full size at ${cap}+ (single attempts not drawn)`]);
        setViewBox(svg, width, used + 8);
        return () => g.remove();
    };
    const drawTeam = (t: SmallTeam, cells: SquareCell[]): Draw => (svg, width) => renderSquareMultiple(svg, cells, { width, side, cap, court: t.court ?? court });
</script>

<div class="mb-3" style="max-width: 420px">
    <ChartSvg draw={drawKey} viewBox={{ width: 420, height: 60 }} title="Colour and size key" desc="Green squares beat the league's FG% from that square, purple trail it; bigger squares hold more attempts." />
</div>
<div class={row} {id}>
    {#each teams as t (t.id)}
        <div class={col}>
            <div class="card h-100">
                <div class="card-body p-2">
                    <p class={`h6 mb-1${t.title ? "" : " text-truncate"}`}>
                        {#if t.href}<a href={t.href}>{t.tricode}</a>{:else}{t.tricode}{/if} <span class="fw-normal text-muted small text-nowrap">{t.name}</span>
                    </p>
                    {#if t.cells !== null || t.attempts > 0}<p class="small mb-1 numeral">{fmtInt(t.attempts)} FGA &middot; {fmtPct(t.fgPct)} FG</p>{/if}
                    {#if t.cells === null}
                        <p class="small text-muted mb-0">Shots unavailable right now.</p>
                    {:else}
                        <ChartSvg draw={drawTeam(t, t.cells)} viewBox={COURT_VIEWBOX} title={`${t.title ?? t.name} shot chart`} desc={`${fmtInt(t.attempts)} attempts; ${t.cells.length} squares with ${MIN_DRAWN_ATTEMPTS} or more.`} />
                    {/if}
                    {#if t.note}<p class="small text-muted mb-0">{t.note}</p>{/if}
                </div>
            </div>
        </div>
    {/each}
</div>
