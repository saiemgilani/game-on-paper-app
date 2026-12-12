<script lang="ts">
// 'game-drive-summary' (G2): Team Stats' Drive Summary, the server's rows (utils/driveSummary.ts) for the window the
// "Show only" select picked. The header is TeamMetricsTable's: the title, then each team's logo linking its season page.
import { espnLogoLeague, leaguePath, type League } from '../../../utils/league';
import type { DriveSummaryRow } from '../../../utils/driveSummary';

interface Props { rows: DriveSummaryRow[]; teamIds: (string | number)[]; league: League; season: number; phoneTab?: string }
const { rows, teamIds, league, season, phoneTab }: Props = $props();
</script>

<div class="table-responsive" data-ptab={phoneTab} data-flag="game-drive-summary">
    <table class="table table-sm table-responsive">
        <caption class="text-muted text-small">Took over on = how the team got the ball; Ended in = how its drive ended. A drive, and all its time, counts in the quarter it started. Times are minutes:seconds.</caption>
        <thead>
            <tr>
                <th class="box-heading">Drive Summary</th>
                {#each teamIds as value}
                    <th style="text-align: center;"><a href={leaguePath(league, `/year/${season}/team/${value}`)}><img class={`img-fluid team-logo-${value}`} width="35px" src={`https://a.espncdn.com/i/teamlogos/${espnLogoLeague(league)}/500/${value}.png`} alt={`ESPN team id ${value}`}/></a></th>
                {/each}
            </tr>
        </thead>
        <tbody>
            {#each rows as row}
                <tr>
                    <td style="text-align: left;" class={row.sub ? 'ps-4 text-muted text-small' : undefined}>{row.label}</td>
                    {#each row.values as v}
                        <td class="numeral" style="text-align: center;">{v}</td>
                    {/each}
                </tr>
            {/each}
        </tbody>
    </table>
</div>
