<script lang="ts">
    import Chart from 'chart.js/auto';
    import { chartGridColor } from '../../resources/chart';
    import { TIERS, type Tier } from '../../utils/conferenceFilter';
    import { LADDER_COLORS, LADDER_METRICS, LADDER_METRIC_KEYS, LADDER_POINT_STYLES, MIN_RANKED_TEAMS, PRESET_LABELS, PRESET_NOUNS, ladder, ladderCell, type ConferenceSeason, type LadderMetric } from '../../utils/conferenceLadder';
    import { ordinal, roundNumber } from '../../utils/misc';

    const { stats }: { stats: ConferenceSeason[] } = $props();

    let tier: Tier = $state('p4');
    let metric: LadderMetric = $state('net_adj_epa');
    const board = $derived(ladder(stats, metric, tier));
    const deepest = $derived(Math.max(1, ...board.lines.flatMap((l) => l.points.map((p) => p?.of ?? 0))));
    const label = $derived(LADDER_METRICS[metric].label);
    const fmt = (v: number) => roundNumber(v, 2, 2);

    // redraw when the OS theme flips, as the site's other themed charts do (OpponentBarChart, WinProbabilityChart)
    let dark = $state(typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    $effect(() => {
        const scheme = window.matchMedia('(prefers-color-scheme: dark)');
        const flip = () => (dark = scheme.matches);
        scheme.addEventListener('change', flip);
        return () => scheme.removeEventListener('change', flip);
    });

    let canvas: HTMLCanvasElement;
    $effect(() => {
        const { seasons, lines } = board;
        const depth = deepest;
        const title = label;
        // the theme's own text colour, so the axes follow dark-*.css like the page does
        const style = getComputedStyle(canvas);
        const ink = style.color;
        const font = { family: style.fontFamily };
        const faint = chartGridColor(ink, dark);
        const palette = dark ? LADDER_COLORS.dark : LADDER_COLORS.light;
        const chart = new Chart(canvas, {
            type: 'line',
            data: {
                labels: seasons.map(String),
                datasets: lines.map((l) => ({
                    label: l.conference,
                    data: l.points.map((p) => p?.rank ?? null),
                    borderColor: palette[l.slot],
                    backgroundColor: palette[l.slot],
                    pointStyle: LADDER_POINT_STYLES[l.slot],
                    pointRadius: 4,
                    pointHoverRadius: 6,
                    borderWidth: 2,
                    spanGaps: false,
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                scales: {
                    x: { ticks: { color: ink, font, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { color: ink } },
                    y: {
                        reverse: true,
                        min: 0.5,
                        max: depth + 0.5,
                        // whole ranks only, 1st at the top
                        afterBuildTicks: (axis) => { axis.ticks = Array.from({ length: depth }, (_, i) => ({ value: i + 1 })); },
                        ticks: { color: ink, font, callback: (v) => ordinal(Number(v)) },
                        title: { display: true, text: `Rank by ${title}`, color: ink, font },
                        grid: { color: faint },
                        border: { color: ink },
                    },
                },
                plugins: {
                    legend: { position: 'bottom', labels: { color: ink, font, usePointStyle: true } },
                    tooltip: {
                        itemSort: (a, b) => Number(a.parsed.y) - Number(b.parsed.y),
                        callbacks: {
                            label: (item) => {
                                const p = lines[item.datasetIndex].points[item.dataIndex];
                                return p ? `${lines[item.datasetIndex].conference}: ${ordinal(p.rank)} of ${p.of}, ${fmt(p.value)} (${p.teams} teams)` : '';
                            },
                            // a conference under the size bar has no point to hover, so the season's tooltip names it
                            afterBody: (items) => {
                                const i = items[0]?.dataIndex;
                                if (i === undefined) return [];
                                return lines.filter((l) => l.notRanked[i] !== null).map((l) => `${l.conference}: not ranked (${l.notRanked[i]} FBS ${l.notRanked[i] === 1 ? 'team' : 'teams'}, fewer than ${MIN_RANKED_TEAMS})`);
                            },
                        },
                    },
                },
            },
        });
        return () => chart.destroy();
    });
</script>

<div class="d-flex flex-wrap gap-2 align-items-center mb-2">
    <div class="d-flex flex-wrap gap-2" role="group" aria-label="Conference group">
        {#each TIERS as t (t)}
        <button type="button" class="btn btn-sm btn-outline-secondary" class:active={tier === t} aria-pressed={tier === t} onclick={() => (tier = t)}>{PRESET_LABELS[t]}</button>
        {/each}
    </div>
    <select id="conference-ladder-metric" aria-label="Metric" class="form-select form-select-sm" style="width:auto" bind:value={metric}>
        {#each LADDER_METRIC_KEYS as m (m)}
        <option value={m}>{LADDER_METRICS[m].label}</option>
        {/each}
    </select>
</div>
<!-- a fixed height, so the chart drawing in after hydration moves nothing below it -->
<div style="position: relative; height: 420px">
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>
<!-- the chart's data as a table: for screen readers, for the three light-mode colours under 3:1, and for a phone -->
<details class="mt-2" id="conference-ladder-table">
    <summary class="text-muted text-small">Every season</summary>
    <div class="table-responsive">
        <table class="table table-sm text-center mt-2">
            <caption class="text-small">Rank among the season's {PRESET_NOUNS[tier]} conferences by {label}, of how many there were. Not ranked: an average on fewer than {MIN_RANKED_TEAMS} FBS teams that season.</caption>
            <thead>
                <tr>
                    <th scope="col">Season</th>
                    {#each board.lines as l (l.conference)}
                    <th scope="col" class="text-nowrap">{l.conference}</th>
                    {/each}
                </tr>
            </thead>
            <tbody>
                {#each board.seasons.map((s, i) => [s, i] as const).slice().reverse() as [season, i] (season)}
                <tr>
                    <th scope="row" class="numeral">{season}</th>
                    {#each board.lines as l (l.conference)}
                    <td class="numeral text-nowrap">{ladderCell(l, i)}</td>
                    {/each}
                </tr>
                {/each}
            </tbody>
        </table>
    </div>
</details>
