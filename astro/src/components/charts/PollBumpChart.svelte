<script lang="ts">
    // The Movement view of /rankings ('rankings-analytics', S10): a few teams' places in one poll by week, No. 1 at the top, a
    // gap where a team was unranked. The page picks the teams (utils/rankings.ts pickSeries) and prints the numbers as a table.
    // No <style> here: /rankings imports this, and a stylesheet would join the page with the flag off too.
    import Chart from 'chart.js/auto';
    import { chartGridColor } from '../../resources/chart';
    import { LADDER_COLORS, LADDER_POINT_STYLES } from '../../utils/conferenceLadder';

    /** `ranks` has one entry per week; null is unranked */
    type Line = { name: string, abbr: string, ranks: (number | null)[] };
    const { lines, weeks, poll }: { lines: Line[], weeks: { tick: string, name: string }[], poll: string } = $props();

    const DEPTH = 25;
    /** from a line's last point to its team's short name */
    const LABEL_GAP = 8;

    // redraw when the OS theme flips, as the site's other themed charts do (OpponentBarChart, ConferenceLadderChart)
    let dark = $state(typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    $effect(() => {
        const scheme = window.matchMedia('(prefers-color-scheme: dark)');
        const flip = () => (dark = scheme.matches);
        scheme.addEventListener('change', flip);
        return () => scheme.removeEventListener('change', flip);
    });

    let canvas: HTMLCanvasElement;
    $effect(() => {
        // the theme's own text color, so the axes follow dark-*.css like the page does
        const style = getComputedStyle(canvas);
        const ink = style.color;
        const family = style.fontFamily;
        const font = { family };
        const labelFont = `bold 12px ${family}`;
        const palette = dark ? LADDER_COLORS.dark : LADDER_COLORS.light;
        const color = (i: number) => palette[i % palette.length];
        const chart = new Chart(canvas, {
            type: 'line',
            data: {
                labels: weeks.map((w) => w.tick),
                datasets: lines.map((l, i) => ({
                    label: l.name,
                    // a plain copy: Astro's client wraps the props in $state, and Chart.js redefines the methods of the array it
                    // is given, which a proxy refuses (test/pollBumpChartClient.dom.test.ts)
                    data: [...l.ranks],
                    borderColor: color(i),
                    backgroundColor: color(i),
                    pointStyle: LADDER_POINT_STYLES[i % LADDER_POINT_STYLES.length],
                    // a team ranked for one week alone has a point and no line
                    pointRadius: 4,
                    pointHoverRadius: 6,
                    borderWidth: 2,
                    spanGaps: false,
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                // room for the widest short name after a last point, as wide as the viewer's own font draws it
                layout: {
                    padding: ({ chart: { ctx } }) => {
                        ctx.save();
                        ctx.font = labelFont;
                        const widest = Math.max(0, ...lines.map((l) => ctx.measureText(l.abbr).width));
                        ctx.restore();
                        return { right: LABEL_GAP + Math.ceil(widest) + 2 };
                    },
                },
                scales: {
                    x: { ticks: { color: ink, font, maxRotation: 0, autoSkip: true, autoSkipPadding: 6 }, title: { display: true, text: 'Week', color: ink, font }, grid: { display: false }, border: { color: ink } },
                    y: {
                        reverse: true,
                        min: 0.5,
                        max: DEPTH + 0.5,
                        afterBuildTicks: (axis) => { axis.ticks = [1, 5, 10, 15, 20, DEPTH].map((value) => ({ value })); },
                        ticks: { color: ink, font, autoSkip: false },
                        title: { display: true, text: `${poll} Rank`, color: ink, font },
                        grid: { color: chartGridColor(ink, dark) },
                        border: { color: ink },
                    },
                },
                plugins: {
                    legend: { position: 'bottom', labels: { color: ink, font, usePointStyle: true } },
                    tooltip: {
                        itemSort: (a, b) => Number(a.parsed.y) - Number(b.parsed.y),
                        callbacks: {
                            title: (items) => (items.length > 0 ? weeks[items[0].dataIndex].name : ''),
                            label: (item) => `${item.dataset.label}: No. ${item.parsed.y}`,
                        },
                    },
                },
            },
            plugins: [{
                id: 'team-at-line-end',
                afterDatasetsDraw: (c) => {
                    const { ctx } = c;
                    ctx.save();
                    ctx.font = labelFont;
                    ctx.textBaseline = 'middle';
                    // two teams tied for a place end on one point: the second name goes below, where the place after a tie is empty
                    const taken = new Map<string, number>();
                    lines.forEach((l, i) => {
                        const at = l.ranks.findLastIndex((r) => r !== null);
                        if (at < 0 || !c.isDatasetVisible(i)) return;
                        const { x, y } = c.getDatasetMeta(i).data[at];
                        const key = `${at}:${l.ranks[at]}`, below = taken.get(key) ?? 0;
                        taken.set(key, below + 1);
                        ctx.fillStyle = color(i);
                        ctx.fillText(l.abbr, x + LABEL_GAP, y + below * 13);
                    });
                    ctx.restore();
                },
            }],
        });
        return () => chart.destroy();
    });
</script>

<!-- a fixed height, so the chart drawing in after hydration moves nothing below it -->
<div style="position: relative; height: 420px">
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>
