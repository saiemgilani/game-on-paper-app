<script lang="ts">
    import Chart from 'chart.js/auto';
    import { chartGridColor } from '../../resources/chart';

    type Day = { label: string, count: number };
    const { days, color }: { days: Day[], color: Record<'light' | 'dark', string> } = $props();

    // redraw when the OS theme flips, as OpponentBarChart does
    let dark = $state(typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    $effect(() => {
        const scheme = window.matchMedia('(prefers-color-scheme: dark)');
        const flip = () => (dark = scheme.matches);
        scheme.addEventListener('change', flip);
        return () => scheme.removeEventListener('change', flip);
    });

    let canvas: HTMLCanvasElement;
    $effect(() => {
        const style = getComputedStyle(canvas);
        const ink = style.color;
        const font = { family: style.fontFamily };
        const bar = dark ? color.dark : color.light;
        const chart = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: days.map((d) => d.label),
                datasets: [{ data: days.map((d) => d.count), backgroundColor: bar, borderColor: bar }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: { ticks: { color: ink, font, maxRotation: 0, autoSkipPadding: 16 }, grid: { display: false }, border: { color: ink } },
                    y: {
                        beginAtZero: true,
                        title: { display: true, text: 'Players', color: ink, font },
                        ticks: { color: ink, font, precision: 0 },
                        grid: { color: chartGridColor(ink, dark) },
                        border: { color: ink },
                    },
                },
                plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: { label: (item) => `Players: ${item.parsed.y}` } } },
            },
        });
        return () => chart.destroy();
    });
</script>

<div style="position: relative; height: 260px">
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>
<!-- the chart's data for screen readers; the class sits on a wrapper, since a hidden table still widens a phone's page -->
<div class="visually-hidden">
<table>
    <caption>Players leaving FBS teams by day</caption>
    <thead><tr><th scope="col">Day</th><th scope="col">Players</th></tr></thead>
    <tbody>
        {#each days as d}
        <tr><th scope="row">{d.label}</th><td>{d.count}</td></tr>
        {/each}
    </tbody>
</table>
</div>
