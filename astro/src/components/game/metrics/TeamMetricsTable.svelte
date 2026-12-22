<script lang="ts">
import type { ProcessedBoxScore } from '../../../resources/python';
import { isRecord, recordOrNull } from '../../../utils/record';
import { teamLogoUrl, type League } from '../../../utils/league';
import { leaguePath } from '../../../utils/league';
import { METRIC_KEY_TITLE_MAPPING, BOX_SCORE_NON_RATE_PERCENT_COLUMNS, BOX_SCORE_NON_RATE_DECIMAL_COLUMNS, BOX_SCORE_NON_RATE_COLUMNS } from '../../../utils/constants';
import { formatNumber, metricDecimalPoints, offenseYardsPerPlay, roundNumber } from '../../../utils/misc';
import { OFFICIAL_TEAM_ROWS, type OfficialTeamRow } from '../../../utils/officialBox';

interface Props {
    title: string
    league: League
    teamKey: string
    season: number
    columns: string[]
    box?: Partial<ProcessedBoxScore> & { official?: OfficialTeamRow[] }
    useSuffix: boolean
    decimalPoints: number
    caption?: string
    /** The game's two teams, away first. A window where one team has not had the ball has no rows for it, so the header cannot come from the box alone. */
    teamIds?: (string | number)[]
    /** 'game-phone-layout': the phone Team Stats tab this table belongs to; omitted, the markup is unchanged */
    phoneTab?: string
}
const { title, league, teamKey, season, columns, box, useSuffix, decimalPoints, caption, teamIds, phoneTab }: Props = $props();

// The selected span can replace the box without remounting the table.
type MetricRow = Record<string, unknown>;

function sectionRows(section: unknown): MetricRow[] {
    return Array.isArray(section) ? section.filter(isRecord) : [];
}

function scalar(value: unknown): number | string | undefined {
    return typeof value === 'number' || typeof value === 'string' ? value : undefined;
}

function metric(value: unknown): number {
    return parseFloat(String(scalar(value) || 0));
}

const firstSection = $derived(sectionRows(Object.values(box ?? {})[0]));
const keys = $derived(teamIds?.length ? teamIds.map(String) : firstSection.map(row => String(row[teamKey])));
const groups = $derived([...new Set(keys)]);

function handleMetricRows(rowKey: string): string {
    const finalDecimalPoints = metricDecimalPoints(decimalPoints);
    if (rowKey.length == 0) {
        return ""
    }
    const splitKeys = rowKey.split(".");

    let item: string;
    let boxKey: string;
    if (splitKeys.length == 1) {
        item = splitKeys[0];
        boxKey = Object.keys(box || {})[0];
    } else {
        item = splitKeys.slice(1).join(".");
        boxKey = splitKeys[0];
    }

    // Iterate the header teams below. Sorting the rows cannot align a missing team.
    const teamBoxScores = sectionRows(recordOrNull(box)?.[boxKey]);

    let result = ""
    // One cell per header team, found by team id; a team with no row in this section gets a dash
    const eachTeam = (cell: (teamData: MetricRow) => void) => {
        for (const team of groups) {
            const teamData = teamBoxScores.find((row) => String(row[teamKey]) === team);
            if (teamData) {
                cell(teamData);
            } else {
                result += `<td class="numeral" style="text-align: center;">—</td>`;
            }
        }
    };
    if (boxKey == "official") {
        // officialTeamBox's preformatted cells: ESPN's box, or the play-by-play count (marked) where ESPN has none
        eachTeam((teamData) => {
            const c = recordOrNull(teamData[item]);
            const title = c?.pbp ? ` title="Not in ESPN's box score: counted from the play-by-play."` : "";
            result += `<td class="numeral" style="text-align: center;"${title}>${typeof c?.text === "string" ? c.text : "—"}${c?.pbp ? "*" : ""}</td>`;
        });
    } else if (item == "EPA_misc") {
        eachTeam((teamData) => {
            let overall = metric(teamData['EPA_overall_total']);
            let off = metric(teamData['EPA_overall_offense']);
            let sp_epa = metric(teamData['EPA_special_teams']);
            let pen_epa = metric(teamData['EPA_penalty']);
            let val = (overall - off - sp_epa - pen_epa)
            result += `<td class="numeral" style="text-align: center;">${roundNumber(val, 2, 2)}</td>`;
        });
    } else if (item == "off_yards") {
        // The overall "Yards" row is the payload's net total: statYardage over
        // scrimmage plays, so the yards lost on sacks are in it, and it is exactly
        // what Yards/Play below is yards over. The pass and rush "Yards" rows
        // under it are the parsed receiving and rushing yards; a sack is in
        // neither, so their sum reads higher (on 62% of 2025 team-games by
        // exactly the sack yardage) and is shown as the tooltip.
        eachTeam((teamData) => {
            const gross = metric(teamData['pass_yards']) + metric(teamData['rush_yards']);
            result += `<td class="numeral" style="text-align: center;" title="Pass + rush: ${gross}">${roundNumber(scalar(teamData['off_yards']) || 0, 2, 0)}</td>`;
        });
    } else if (item == "yards_per_play") {
        // Sack yardage included (offenseYardsPerPlay): the "Yards" row above over the
        // scrimmage plays. The tooltip spells that division out.
        eachTeam((teamData) => {
            const val = offenseYardsPerPlay(teamData);
            const title = `${teamData['off_yards'] ?? 0} net yards (sacks included) on ${teamData['scrimmage_plays'] ?? 0} plays`;
            result += `<td class="numeral" style="text-align: center;" title="${title}">${val === null ? '—' : roundNumber(val, 2, 2)}</td>`;
        });
    }  else if (item == "avg_field_position") {
        eachTeam((teamData) => {
            const val = metric(teamData[item]);
            let prefix = (val >= 50) ? "Own" : "Opp"
            let printedVal = (val >= 50) ? (100 - val) : val
            result += `<td class="numeral" style="text-align: center;">${prefix} ${roundNumber(printedVal, 2, 0)}</td>`;
        });
    } else if (item == "avg_start_ep") {
        // EP of the drive starts; a team with no drive in the window gets a dash, not 0
        eachTeam((teamData) => {
            result += `<td class="numeral" style="text-align: center;">${formatNumber(teamData[item], 2)}</td>`;
        });
    } else if (["drive_total_gained_yards_rate"].includes(item)) {
        eachTeam((teamData) => {
            const val = metric(teamData[item]);
            result += `<td class="numeral" style="text-align: center;">${roundNumber(val, 2, 0)}%</td>`;
        });
    }  else if (["kickoff_touchback_rate", "rz_success_rate", "so_success_rate", "rz_touchdown_rate", "so_touchdown_rate"].includes(item)) {
        eachTeam((teamData) => {
            const val = metric(teamData[item]);
            result += `<td class="numeral" style="text-align: center;">${roundNumber(Number(val) * 100, 2, 0)}%</td>`;
        });
    } else if (["fg_attempts"].includes(item)) {
        eachTeam((teamData) => {
            const denom = metric(teamData[item]);
            const num = metric(teamData["fg_made"]);
            let pct = (denom == 0) ? 0 : num / denom
            if (denom == 0) {
                result += `<td class="numeral" style="text-align: center;">—</td>`;
            } else {
                result += `<td class="numeral" style="text-align: center;">${num}/${denom} (${roundNumber(pct * 100, 2, 0)}%)</td>`;
            }
        });
    } else if (["third_down_conversions", "third_down_expected"].includes(item)) {
        eachTeam((teamData) => {
            const denom = metric(teamData["third_down_opportunities"]);
            const num = metric(teamData[item]);
            let pct = (denom == 0) ? 0 : num / denom
            let places = item == "third_down_expected" ? 1 : 0
            if (denom == 0) {
                result += `<td class="numeral" style="text-align: center;">—</td>`;
            } else {
                result += `<td class="numeral" style="text-align: center;">${roundNumber(num, 2, places)} (${roundNumber(pct * 100, 2, 0)}%)</td>`;
            }
        });
    } else if (BOX_SCORE_NON_RATE_PERCENT_COLUMNS.includes(item)) {
        eachTeam((teamData) => {
            const val = metric(teamData[item]);
            result += `<td class="numeral" style="text-align: center;">${roundNumber(val, 2, 0)}%</td>`;
        });
    } else if (BOX_SCORE_NON_RATE_DECIMAL_COLUMNS.includes(item)) {
        eachTeam((teamData) => {
            const val = metric(teamData[item]);
            result += `<td class="numeral" style="text-align: center;">${roundNumber(val, 2, finalDecimalPoints)}</td>`;
        });
    } else if (BOX_SCORE_NON_RATE_COLUMNS.includes(item)) {
        eachTeam((teamData) => {
            const val = scalar(teamData[item]) || 0;
            result += `<td class="numeral" style="text-align: center;">${val}</td>`;
        });
    } else if (item.startsWith("scripted.") || item.startsWith("non_scripted.")) {
        const script = item.split(".")[0]
        const metric = item.replace(script + ".", "")
        // One cell per header team, found by team id. A team with no drive of this kind
        // in the span has no row at all, so reading the rows in order would put the other
        // team's numbers under its logo; it gets a dash instead.
        for (const team of groups) {
            const teamData = teamBoxScores.find((row) => String(row[teamKey]) === team && row["script"] === script);
            const val = scalar(teamData?.[metric]);
            if (val === undefined || val === null) {
                result += `<td class="numeral" style="text-align: center;">—</td>`;
            } else if (["epa_per_play", "points_per_drive"].includes(metric)) {
                result += `<td class="numeral" style="text-align: center;">${roundNumber(val, 2, 2)}</td>`;
            } else if (metric == "success_rate") {
                result += `<td class="numeral" style="text-align: center;">${roundNumber(Number(val) * 100, 2, 0)}%</td>`;
            } else {
                result += `<td class="numeral" style="text-align: center;">${val}</td>`;
            }
        }
    } else {
        eachTeam((teamData) => {
            const val = scalar(teamData[item]) || 0;
            let rate: number;
            if (useSuffix) {
                rate = 100.0 * Number(teamData[`${item}_rate`])
            } else {
                rate = 100.0 * (metric(val) / parseFloat(String(teamData["scrimmage_plays"])))
            }
            result += `<td class="numeral" style="text-align: center;">${val} (${roundNumber(rate, 2, 0)}%)</td>`;
        });
    }
    return result;
}

const V2_METRIC_KEY_TITLE_MAPPING_OVERRIDES: Record<string, string> = {
    "EPA_success" : "Plays",
    "EPA_success_pass" : "When Passing",
    "EPA_success_rush" : "When Rushing",
    "EPA_success_standard_down" : "On Standard Downs",
    "EPA_success_passing_down": "On Passing Downs",
    "EPA_success_early_down": "On Early Downs",
    "EPA_success_early_down_pass": "Successful Passes (Rate)",
    "EPA_success_early_down_rush": "Successful Rushes (Rate)",
    "early_downs": "Plays",
    "early_down_pass": "Passes",
    "early_down_rush": "Rushes",
    "EPA_success_late_down": "On Late Downs",
    "EPA_success_late_down_pass": "Successful Passes (Rate)",
    "EPA_success_late_down_rush": "Successful Rushes (Rate)",
    "late_downs": "Plays",
    "late_down_pass": "Passes",
    "late_down_rush": "Rushes",
    "middle_8": "Plays",
    "middle_8_pass": "Passes",
    "middle_8_rush": "Rushes",
    "EPA_middle_8": "EPA",
    "EPA_middle_8_success": "During \"Middle 8\"",
    "EPA_middle_8_success_pass": "Successful Passes (Rate)",
    "EPA_middle_8_success_rush": "Successful Rushes (Rate)",
    "EPA_middle_8_per_play" : "EPA/play",
    "EPA_early_down" : "EPA",
    "EPA_early_down_per_play" : "EPA/Play",
    "EPA_late_down" : "EPA",
    "EPA_late_down_per_play" : "EPA/Play",
    "late_down_avg_distance" : "Avg Distance",
    "early_down_first_down" : "First Downs Created",
};

const OFFICIAL_TITLES: Record<string, string> = Object.fromEntries(OFFICIAL_TEAM_ROWS);

function getMetricTitle(rowKey: string): string {
    if (rowKey.startsWith("official.")) return OFFICIAL_TITLES[rowKey.slice("official.".length)] ?? rowKey;
    const splitKeys = rowKey.split(".");
    const item = splitKeys.length > 1 ? splitKeys.slice(1).join(".") : splitKeys[0];

    const title = V2_METRIC_KEY_TITLE_MAPPING_OVERRIDES[item] || METRIC_KEY_TITLE_MAPPING[item] || item;
    const anchor = item === 'line_yards' ? 'ol-line-yards' : item === 'rushing_highlight_yards' ? 'highlight-yards' : null;
    return anchor ? `<a href="${leaguePath(league, '/glossary')}#${anchor}">${title}</a>` : title;
}
</script>

<div class="table-responsive" data-ptab={phoneTab}>
    <table class="table table-sm table-responsive">
        {#if caption}
            <caption class="text-muted text-small">{caption}</caption>
        {/if}
        <thead>
            <tr>
                <th class="box-heading">{title}</th>
                {#each groups as value}
                    <th style="text-align: center;"><a href={leaguePath(league, `/year/${season}/team/${value}`)}><img class={`img-fluid team-logo-${value}`} width="35px" src={teamLogoUrl(league, value, false)} alt={`ESPN team id ${value}`}/></a></th>
                {/each}
            </tr>
        </thead>
        <tbody>
            {#each columns as item}
                <tr>
                        <td style="text-align: left;">{@html getMetricTitle(item)}</td>
                        {@html handleMetricRows(item)}
                </tr>
            {/each}
        </tbody>
    </table>
</div>