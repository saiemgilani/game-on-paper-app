<script lang="ts">
import Chart from 'chart.js/auto'
import type { ChartItem } from "chart.js";
import { waitForElement, cleanLocation, cleanField } from "../../utils/misc";
import { generateRadarConfig, generateRadarDataset } from '../../utils/radar';
import { leagueFromLocation } from '../../utils/league';

// league comes from the page; leagueFromLocation() is the client:only fallback
const { homeTeam, awayTeam, teamData, league = leagueFromLocation(), colors = null } = $props();

let offRadarChart: Chart | null = null;
let defRadarChart: Chart | null = null;

async function waitToGenerateChart() {
    try {
        const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;

        const offRadarCtx = await waitForElement(document, "offensive-canvas");
        const defRadarCtx = await waitForElement(document, "defensive-canvas");

        const awayTeamTitle = teamData[0].season ? `${teamData[0].season} ${cleanField(awayTeam, "school")}` : cleanField(awayTeam, "school")
        const homeTeamTitle = teamData[1].season ? `${teamData[1].season} ${cleanField(homeTeam, "school")}` : cleanField(homeTeam, "school")

        if (offRadarChart) {
            offRadarChart?.destroy()
        }

        offRadarChart = new Chart(
            offRadarCtx as ChartItem,
            generateRadarConfig(
                generateRadarDataset(teamData, "Offensive", "Defensive", isDarkMode, league, colors),
                `${awayTeamTitle} Offense vs ${homeTeamTitle} Defense`,
                isDarkMode,
                true
            )
        );


        if (defRadarChart) {
            defRadarChart?.destroy()
        }

        defRadarChart = new Chart(
            defRadarCtx as ChartItem,
            generateRadarConfig(
                generateRadarDataset(teamData, "Defensive", "Offensive", isDarkMode, league, colors),
                `${awayTeamTitle} Defense vs ${homeTeamTitle} Offense`,
                isDarkMode,
                true
            )
        );

    } catch (e) {
        console.error(e);
        const container = document.getElementById(`radar_container`);
        if (container) {
            container.innerHTML = `<div class="col-12"><p class='m-0 mb-3 text-muted text-small'>Unable to generate charts. Please reach out to <a href="https://bsky.app/profile/akeaswaran.me">@akeaswaran.me</a> or <a href="https://bsky.app/profile/saiemgilani.bsky.social">@saiemgilani</a> on Bluesky with the page and chart options you're trying to access.</p></div>`
        }
    }
}

// with the page's per-theme colours, redraw in the other pair when the theme flips
// (waitToGenerateChart destroys the old charts first)
$effect(() => {
    if (!colors) return;
    const theme = window.matchMedia('(prefers-color-scheme: dark)');
    theme.addEventListener('change', waitToGenerateChart);
    return () => theme.removeEventListener('change', waitToGenerateChart);
});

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

<div class="row mb-3" id="radar_container">
    <div class="col-lg-6 col-xs-12 mb-xs-3">
        <canvas id="offensive-canvas" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 1 / 1;" width="400px" height="400px"></canvas>
    </div>
    <div class="col-lg-6 col-xs-12 mb-xs-3">
        <canvas id="defensive-canvas" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 1 / 1;" width="400px" height="400px"></canvas>
    </div>
</div>