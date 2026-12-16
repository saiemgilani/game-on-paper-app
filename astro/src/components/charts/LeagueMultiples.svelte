<script lang="ts">
    // League small multiples (S11, 'league-multiples'): one island draws every team's small chart on one shared pair of
    // axes, and a press enlarges one against the median of the conference's teams, in a native <dialog> as the Feedback sheet is.
    import { flushSync } from 'svelte';
    import Chart from 'chart.js/auto';
    import { chartGridLines } from '../../resources/chart';
    import { formatMetricValue } from '../../utils/misc';
    import { FLIPPED_NOTE, type Multiples, type MultiplesMetric, type MultiplesTeam } from '../../utils/multiples';

    type Colors = Record<'light' | 'dark', { line: string, median: string }>;
    type Team = MultiplesTeam & { logo: string, colors: Colors };
    type Props = Pick<Multiples, 'weeks' | 'median' | 'scale'> & { teams: Team[], title: string, conference: string, metric: MultiplesMetric };
    const { teams, weeks, median, scale, title, conference, metric }: Props = $props();

    const fmt = (v: unknown) => formatMetricValue(v, 'num2', metric === 'margin');
    // less allowed is better, so a defense's axis is flipped, as on the site's other charts (TrendsChart, ChartBuilder)
    const flipped = $derived(metric === 'def');
    const medianTitle = $derived(`${conference} median`);
    const labels = $derived(new Map(weeks.map((w) => [w.x, w.label])));
    const medians = $derived(new Map(median.map((m) => [m.x, m.y])));
    // a week's cell: its game, both when a team played twice, or a dash
    const cell = (t: Team, x: number) => t.games.filter((g) => Math.floor(g.x) === x).map((g) => fmt(g.y)).join(' / ') || '—';

    let picked: Team | null = $state(null);
    let dialog: HTMLDialogElement;
    function enlarge(team: Team) {
        // drawn before it opens, so the focus lands on the Close button and not on an empty dialog
        flushSync(() => (picked = team));
        dialog.showModal();
    }

    // redraw when the OS theme flips, as the site's other themed charts do (OpponentBarChart, ConferenceLadderChart)
    let dark = $state(typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    $effect(() => {
        const scheme = window.matchMedia('(prefers-color-scheme: dark)');
        const flip = () => (dark = scheme.matches);
        scheme.addEventListener('change', flip);
        return () => scheme.removeEventListener('change', flip);
    });

    // no animation, small or large: nothing to reduce for a reader who asks for less motion
    const draw = (team: Team, large: boolean) => (canvas: HTMLCanvasElement) => {
        // the theme's own text color, so the axes follow dark-*.css like the page does
        const style = getComputedStyle(canvas);
        const ink = style.color;
        const font = { family: style.fontFamily, ...(large ? {} : { size: 10 }) };
        const color = dark ? team.colors.dark : team.colors.light;
        // plain copies: Astro's client hands the props over as $state proxies, and Chart.js redefines the methods of an array it
        // is given, which a proxy refuses (test/multiplesClient.dom.test.ts)
        const games = $state.snapshot(team.games), medianLine = $state.snapshot(median);
        const chart = new Chart(canvas, {
            type: 'line',
            data: {
                datasets: [
                    { label: team.name, data: games, borderColor: color.line, backgroundColor: color.line, borderWidth: 2, pointRadius: large ? 4 : 2 },
                    ...(large && median.length > 0 ? [{ label: medianTitle, // a week without a median is a null, where the line breaks (Chart.js draws one so; its Point type has no null)
                        data: medianLine as { x: number, y: number }[], spanGaps: false, borderColor: color.median, backgroundColor: color.median, borderWidth: 2, borderDash: [5, 5], pointRadius: 2 }] : []),
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                // a small chart is a button: its one interaction is the press
                ...(large ? { interaction: { mode: 'nearest' as const, axis: 'x' as const, intersect: false } } : { events: [] }),
                scales: {
                    x: {
                        type: 'linear',
                        min: weeks[0].x - 0.5,
                        max: weeks[weeks.length - 1].x + 0.5,
                        afterBuildTicks: (axis) => { axis.ticks = weeks.map((w) => ({ value: w.x })); },
                        ticks: { color: ink, font, maxRotation: 0, autoSkip: true, autoSkipPadding: large ? 6 : 12, callback: (v) => labels.get(Number(v)) ?? '' },
                        title: { display: large, text: 'Week', color: ink, font },
                        grid: { display: false },
                        border: { color: ink },
                    },
                    y: {
                        reverse: flipped,
                        min: scale.min,
                        max: scale.max,
                        afterBuildTicks: (axis) => { if (!large) axis.ticks = [...new Set([scale.min, 0, scale.max])].map((value) => ({ value })); },
                        ticks: { color: ink, font, stepSize: 0.25, callback: (v) => fmt(v) },
                        title: { display: large, text: title, color: ink, font },
                        grid: chartGridLines(ink, dark),
                        border: { color: ink },
                    },
                },
                plugins: {
                    legend: { display: large, position: 'bottom', labels: { color: ink, font, usePointStyle: true, pointStyle: 'line' } },
                    tooltip: {
                        callbacks: {
                            title: () => '',
                            label: (item) => (item.datasetIndex === 0 ? `${games[item.dataIndex].label}: ${fmt(item.parsed.y)}` : `${medianTitle}: ${fmt(item.parsed.y)} (${medianLine[item.dataIndex].teams} teams)`),
                        },
                    },
                },
            },
        });
        return () => chart.destroy();
    };
</script>

<div class="row row-cols-2 row-cols-md-3 row-cols-xl-4 g-2 mb-3" id="multiples-grid">
    {#each teams as t (t.id)}
    <div class="col">
        <button type="button" class="w-100 p-2 border rounded bg-transparent text-reset text-start" aria-haspopup="dialog" aria-label={`Enlarge ${t.name}`} data-team={t.id} onclick={() => enlarge(t)}>
            <span class="d-flex align-items-center mb-1"><img class={`team-logo-${t.id} me-2`} width="20" height="20" src={t.logo} alt="" /><span class="text-truncate">{t.name}</span></span>
            <!-- a fixed height, so the charts drawing in after hydration move nothing -->
            <span class="d-block position-relative small-chart"><canvas {@attach draw(t, false)} aria-hidden="true"></canvas></span>
        </button>
    </div>
    {/each}
</div>

<!-- the charts' data as a table: for screen readers, and for anyone who wants the numbers -->
<details class="mb-3" id="multiples-table">
    <summary class="text-muted text-small">Every game</summary>
    <div class="table-responsive">
        <table class="table table-sm table-fix-first-col text-center mt-2">
            <caption class="visually-hidden">{title} by week</caption>
            <thead>
                <tr><th scope="col" class="text-start">Team</th>{#each weeks as w (w.x)}<th scope="col">{w.label}</th>{/each}</tr>
            </thead>
            <tbody>
                {#each teams as t (t.id)}
                <tr><th scope="row" class="text-start text-nowrap fw-normal">{t.name}</th>{#each weeks as w (w.x)}<td class="numeral text-nowrap">{cell(t, w.x)}</td>{/each}</tr>
                {/each}
                {#if median.length > 0}
                <tr><th scope="row" class="text-start text-nowrap">Median</th>{#each weeks as w (w.x)}<td class="numeral text-nowrap">{fmt(medians.get(w.x))}</td>{/each}</tr>
                {/if}
            </tbody>
        </table>
    </div>
</details>

<dialog class="multiples-dialog p-0" bind:this={dialog} aria-labelledby="multiples-dialog-title" onclose={() => (picked = null)} onclick={(e) => { if (e.target === dialog) dialog.close(); }}>
    {#if picked}
    <div class="modal-content">
        <div class="modal-header">
            <h2 class="modal-title fs-5 d-flex align-items-center" id="multiples-dialog-title"><img class={`team-logo-${picked.id} me-2`} width="25" height="25" src={picked.logo} alt="" />{picked.name}</h2>
            <button type="button" class="btn-close" aria-label="Close" onclick={() => dialog.close()}></button>
        </div>
        <div class="modal-body">
            <div class="position-relative large-chart"><canvas {@attach draw(picked, true)} aria-hidden="true"></canvas></div>
            {#if flipped}<p class="text-muted text-small m-0">{FLIPPED_NOTE}</p>{/if}
            {#if metric === 'margin'}<p class="text-muted text-small m-0">Zero is the line to compare with: above it, the team gained more EPA/play than it allowed.</p>
            {:else if median.length === 0}<p class="text-muted text-small m-0">No median: no week had three of these teams playing.</p>{/if}
            <div class="visually-hidden">
                <table>
                    <caption>{title} by game</caption>
                    <thead><tr><th scope="col">Game</th><th scope="col">{title}</th>{#if median.length > 0}<th scope="col">{medianTitle}</th>{/if}</tr></thead>
                    <tbody>
                        {#each picked.games as g (g.x)}
                        <tr><th scope="row">{g.label}</th><td>{fmt(g.y)}</td>{#if median.length > 0}<td>{fmt(medians.get(Math.floor(g.x)))}</td>{/if}</tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        </div>
    </div>
    {/if}
</dialog>

<style>
    .small-chart { height: 110px; }
    .large-chart { height: min(26rem, 60dvh); }
    .multiples-dialog {
        border: 0;
        background: transparent;
        color: inherit; /* a dialog defaults to CanvasText, black even in dark mode */
        width: min(50rem, 100% - 1rem);
        max-width: 100%;
    }
</style>
