
<script>
import { untrack } from 'svelte';
import Chart from 'chart.js/auto';
import { chartGridLines } from '../../resources/chart';
import { cleanAbbreviation,  getCurrentViewport, adjustTeamColorsForContrast, hexToRgb, calculateCumulativeSums, roundNumber, waitForElement } from '../../utils/misc';
// staticHead: the page has its own heading (the chart's page for other sites, 'chart-embeds'), so the chart leaves its out
const { id, plays, homeTeam, awayTeam, colors = null, staticHead = false } = $props();

async function generateChart() {
    const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;

    let homeTeamEPA = calculateCumulativeSums(plays.filter(p => (p.pos_team == homeTeam.id)).map(p => p.expectedPoints.added)).map((p, idx) => { return { "x": (idx + 1), "y": p } });
    let awayTeamEPA = calculateCumulativeSums(plays.filter(p => (p.pos_team == awayTeam.id)).map(p => p.expectedPoints.added)).map((p, idx) => { return { "x": (idx + 1), "y": p } });

    homeTeamEPA.splice(0, 0, {
        x: 0,
        y: 0
    });

    awayTeamEPA.splice(0, 0, {
        x: 0,
        y: 0
    });

    // the page's colour decision for this theme when it made one ('game-colours'), else the legacy per-chart rule
    const pair = colors && (isDarkMode ? colors.dark : colors.light)
    const [awayTeamColor, homeTeamColor] = pair ? [hexToRgb(pair.away), hexToRgb(pair.home)] : adjustTeamColorsForContrast(awayTeam, homeTeam)

    const epChart = new Chart(document.getElementById("epChart"), {
        type: 'scatter',
        data: {
            datasets: [
                {
                    data: homeTeamEPA,
                    showLine: true,
                    fill: false,
                    lineTension: 0,
                    label: cleanAbbreviation(homeTeam),
                    backgroundColor: [`rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 0.5)`],
                    borderColor: [`rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 1.0)`],
                    borderWidth: 3,
                    pointHoverBackgroundColor: `rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 1.0)`,
                    pointHoverBorderColor: `rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 1.0)`,
                    pointBorderColor: `rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 1.0)`,
                    pointBackgroundColor: `rgba(${homeTeamColor.r},${homeTeamColor.g},${homeTeamColor.b}, 1.0)`,
                    pointRadius: 1.5
                },
                {
                    data: awayTeamEPA,
                    showLine: true,
                    fill: false,
                    lineTension: 0,
                    label: cleanAbbreviation(awayTeam),
                    backgroundColor: [`rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 0.5)`],
                    borderColor: [`rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 1.0)`],
                    borderWidth: 3,
                    pointHoverBackgroundColor: `rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 1.0)`,
                    pointHoverBorderColor: `rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 1.0)`,
                    pointBorderColor: `rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 1.0)`,
                    pointBackgroundColor: `rgba(${awayTeamColor.r},${awayTeamColor.g},${awayTeamColor.b}, 1.0)`,
                    pointRadius: 1.5
                }
            ]
        },
        plugins: [
            {
                beforeDatasetDraw: (chart) => {
                    let viewport = getCurrentViewport(document, window)
                    if (viewport == "xl" || viewport == "lg") {
                        let sizeWidth = chart.ctx.canvas.clientWidth;
                        let sizeHeight = chart.ctx.canvas.clientHeight;
                        let imgSize = 75.0;

                        chart.ctx.save()
                        chart.ctx.textAlign = "right"
                        chart.ctx.font = "8px Helvetica";
                        chart.ctx.fillStyle = (isDarkMode) ? '#e8e6e3' : '#525252';
                        chart.ctx.fillText("From GameOnPaper.com, by Akshay Easwaran (@akeaswaran)\nand Saiem Gilani (@saiemgilani)", sizeWidth - (imgSize / 4.0), 7.5 * (sizeHeight / 8) - 35)
                        chart.ctx.restore();
                    }
                }
            }
        ],
        options: {
            ...(still ? { animation: false } : {}),
            showLine: true,
            responsive: true,
            legend: {
                display: true
            },
            font: {
                color: (isDarkMode) ?  '#e8e6e3' : '#525252'
            },
            plugins: {
                tooltip: {
                    callbacks: {
                        title: function(contexts) {
                            return `Off Play Number: ${contexts[0].dataIndex}` 
                        },
                        label: function(context) {
                            let label = context.dataset.label || '';

                            if (label) {
                                label += ': ';
                            }
                            if (context.parsed.y !== null) {
                                label += roundNumber(context.parsed.y, 2, 2);
                            }
                            return label;
                        }
                    }
                }
            },
            scales: {
                y: {
                    border: { color: (isDarkMode) ? "#8D8D8D" : "#AAAAAA" },
                    ticks: {
                        color: (isDarkMode) ?  '#e8e6e3' : '#525252'
                    },
                    title: {
                        display: true,
                        text: "Total Offensive EPA",
                        color: (isDarkMode) ?  '#e8e6e3' : '#525252',
                        font: {
                            family: '"Chivo", "Fira Mono", serif'
                        },
                    },
                    grid: chartGridLines(getComputedStyle(document.body).color, isDarkMode),
                },
                x: {
                    border: { color: (isDarkMode) ? "#8D8D8D" : "#AAAAAA" },
                    ticks: {
                        color: (isDarkMode) ?  '#e8e6e3' : '#525252'
                    },
                    title: {
                        display: true,
                        text: "Scrimmage Play Number",
                        color: (isDarkMode) ?  '#e8e6e3' : '#525252',
                        font: {
                            family: '"Chivo", "Fira Mono", serif'
                        },
                    },
                    grid: chartGridLines(getComputedStyle(document.body).color, isDarkMode),
                }
            }
        }
    })

    // a property, not a listener: a theme redraw must replace the handler bound to the old chart
    const download = document.getElementById("ep-download");
    if (!download) return; // staticHead: no download line
    download.onclick = function() {
        download.href = epChart.toBase64Image('image/png');
    };
    download.removeAttribute('inert');
}

async function waitToGenerateChart() {
    try {
        const context = await waitForElement(document, "epChart")
        await generateChart()
    } catch (e) {
        console.error(e);
        const container = document.getElementById("ep_container");
        if (container) {
            container.innerHTML = `<p class='m-0 mb-3 text-muted text-small'>Unable to generate chart. Please reach out to <a href="https://bsky.app/profile/akeaswaran.me">@akeaswaran.me</a> or <a href="https://bsky.app/profile/saiemgilani.bsky.social">@saiemgilani</a> on Bluesky with the page and chart options you're trying to access.</p>`
        }
    }
}

// redraw when the theme flips: the per-theme colours, and the dark flag the ticks, borders and grid alpha read at
// generation, must follow the new theme with or without `colors` (CodeRabbit on #339)
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    Chart.getChart("epChart")?.destroy()
    waitToGenerateChart()
})

// new plays on a live page (utils/liveRefresh.ts gives the island its new props): redraw, without the opening animation
let opened = false, still = false;
$effect(() => {
    void [plays];
    if (!opened) { opened = true; return; }
    untrack(() => {
        still = true;
        Chart.getChart("epChart")?.destroy()
        waitToGenerateChart()
    });
})

if (document.readyState !== 'loading') {
    console.log(`DOM ready state`)
    waitToGenerateChart()
} else {
    document.addEventListener('DOMContentLoaded', () => {
        console.log(`DOM content loaded state`)
        waitToGenerateChart()
    })
}

</script>

<div class="row">
    <div>
        {#if !staticHead}
        <h2 class="mb-0">Expected Points</h2>
        <p class="text-small"><a id="ep-download" download={`game-ep-${id}.png`} href="#epChart" inert>Download Chart</a></p>
        {/if}
    </div>
    <div class="w-100"  width="900" height="380" id="ep_container"><canvas id="epChart" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 2 / 1;"></canvas></div>
</div>
