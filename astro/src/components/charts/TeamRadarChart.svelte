<script lang="ts">
import Chart from 'chart.js/auto'
import type { ChartItem } from "chart.js";
import { waitForElement, cleanField } from "../../utils/misc";
import { generateRadarConfig, generateRadarDataset } from '../../utils/radar';
import { leagueFromLocation } from '../../utils/league';
import { stampExportStyle } from '../../utils/chartExport';

// league comes from the page; leagueFromLocation() is the client:only fallback
const { team, teamData, showSeasonPicker, league = leagueFromLocation() } = $props();
const maxSeason = $derived(Math.max(...(teamData.map((t: { season: number }) => t.season))))
let season = $derived(maxSeason)
const availableTeamSeasons = $derived([...new Set(teamData.map((t: { season: number }) => t.season))])

let offRadarChart: Chart | null = null;
let defRadarChart: Chart | null = null;

async function waitToGenerateChart() {
    try {
        const selectedTeamData = teamData.filter((p: any) => parseInt(p.season) == parseInt(String(season)))
        const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;

        const offRadarCtx = await waitForElement(document, "offensive-canvas");
        const defRadarCtx = await waitForElement(document, "defensive-canvas");

        if (offRadarChart) {
            offRadarChart?.destroy()
        }

        offRadarChart = new Chart(
            offRadarCtx as ChartItem,
            generateRadarConfig(
                generateRadarDataset(selectedTeamData, "Offensive", null, isDarkMode, league),
                `${cleanField(team, "school")} ${season} Offensive Profile`,
                isDarkMode,
                false
            )
        );


        if (defRadarChart) {
            defRadarChart?.destroy()
        }

        stampExportStyle(offRadarChart.canvas);

        defRadarChart = new Chart(
            defRadarCtx as ChartItem,
            generateRadarConfig(
                generateRadarDataset(selectedTeamData, "Defensive", null, isDarkMode, league),
                `${cleanField(team, "school")} ${season} Defensive Profile`,
                isDarkMode,
                false
            )
        );
        stampExportStyle(defRadarChart.canvas);

    } catch (e: any) {
        console.error(`ERROR while loading radars: ${e}, ${e.stack}`);
        const container = document.getElementById(`radar_container`);
        if (container) {
            container.innerHTML = `<div class="col-12"><p class='m-0 mb-3 text-muted text-small'>Unable to generate charts. Please reach out to <a href="https://bsky.app/profile/akeaswaran.me">@akeaswaran.me</a> or <a href="https://bsky.app/profile/saiemgilani.bsky.social">@saiemgilani</a> on Bluesky with the page and chart options you're trying to access.</p></div>`
        }
    }
}

if (document.readyState !== 'loading') {
    console.log(`DOM ready state`)
    waitToGenerateChart()
} else {
    document.addEventListener('DOMContentLoaded', () => {
        console.log(`DOM content loaded state`)
        waitToGenerateChart()
    })
}

function onChangeValue(e: Event) {
    season = parseInt(e.target.value)
    waitToGenerateChart()
}

</script>


<div class="container">
    {#if showSeasonPicker}
    <div class="row mb-3">
        <div class="col-lg-6 col-xs-12">
            <h2 class="d-inline">Profile History</h2>
            <p class="text-small text-muted">{league === 'cfb' ? 'Data shown is from FBS vs FBS games only. ' : ''}Based on <a href="https://bsky.app/profile/espnbillc.bsky.social">Bill Connelly</a>'s team profile radars (<a href="https://www.sbnation.com/college-football/2018/7/16/17532360/georgia-tech-football-2018-preview-schedule-roster">example</a>).</p>
        </div>
        <div class="ms-auto col-lg-2 col-xs-12">
            <select class="form-select form-select-md" onchange={onChangeValue}>
				<option value="-1" disabled>Choose Season...</option>
				{#each teamData as t}
					<option value={t.season} selected={(season == t.season)}>{t.season}</option>
				{/each}
            </select>
        </div>
    </div>
    {/if}
    <div class="row mb-3" id="radar_container">
        <div class="col-lg-6 col-xs-12 mb-xs-3">
            <canvas id="offensive-canvas" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 1 / 1;" width="400px" height="400px"></canvas>
        </div>
        <div class="col-lg-6 col-xs-12 mb-xs-3">
            <canvas id="defensive-canvas" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 1 / 1;" width="400px" height="400px"></canvas>
        </div>
    </div>
</div>