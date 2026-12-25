<script lang="ts">
import { untrack } from 'svelte';
import { parseSpan } from '../../../utils/span';
import TeamMetricsTable from './TeamMetricsTable.svelte';
import BinionBoxScore from './BinionBoxScore.svelte';
import { OFFICIAL_TEAM_ROWS } from '../../../utils/officialBox';

const EMPTY_PROCESSED_BOX_SCORE = {
  defensive: [],
  drives: [],
  pass: [],
  receiver: [],
  rush: [],
  situational: [],
  team: [],
  turnover: [],
}

// officialTeam: utils/officialBox.ts officialTeamBox rows (the 'official-team-box' flag), full game only
// nonGarbage: the full-game box without garbage time and runRows: the Overall box's run rows (both 'non-garbage-stats')
// phoneTabs: 'game-phone-layout' (components/game/GamePhoneLayout.astro) -- each table names its phone tab and the
// page's sticky "Show only" bar drives the span; omitted, the markup is unchanged
// spanKeys, spansUrl: 'lean-game-html' (utils/leanGameHtml.ts) -- advBoxScoreSpans holds the Game box only, spanKeys
// every span's key, and the rest load from spansUrl on the first pick; omitted, every span is in advBoxScoreSpans
// startSpan: 'game-span-filter' -- the span the page's ?span= opens on, its box in advBoxScoreSpans; omitted, the full game
// byPeriod: 'quarter-heat-matrix' -- the button that opens the By period pop-out (utils/periodMatrixView.ts wires it)
const { season, advBoxScoreSpans, league, percentiles, teamIds, officialTeam = null, nonGarbage = null, runRows = false, phoneTabs = false, spanKeys = null, spansUrl = null, byPeriod = false, startSpan = "all" } = $props();
const tab = (t: string) => (phoneTabs ? t : undefined);
const availableSpans = $derived(((spanKeys ?? Object.keys(advBoxScoreSpans)) as string[]).map(parseSpan).filter(p => !!p))
let spans: Record<string, any> = $derived(advBoxScoreSpans);
// svelte-ignore state_referenced_locally
let selectedSpan = $state(startSpan);
// the toggle is the full game's only: a window shows every play in it
let garbageOut = $state(false);
const showingNonGarbage = $derived(!!nonGarbage && garbageOut && selectedSpan == "all");
let selectedBoxScore = $derived((showingNonGarbage ? nonGarbage : spans[selectedSpan]) || EMPTY_PROCESSED_BOX_SCORE)

// one request for every missing span; a failed one, or one still pending after 15 s, is retried on the next pick
let loading: Promise<void> | null = null;
function loadSpans(): Promise<void> {
    // (no AbortSignal.timeout before iOS Safari 16: there the load is bounded by the browser's own timeout)
    const timeout = typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(15_000) } : {};
    loading ??= fetch(spansUrl, timeout).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`spans.json ${r.status}`))))
        .then((more) => { spans = { ...more, ...spans }; })
        .catch((e) => { loading = null; throw e; });
    return loading;
}
// the span last asked for: a slow load never overrides a later pick
// svelte-ignore state_referenced_locally
let wanted = startSpan;
// the span being loaded: the tables dim and say they are busy until it lands, so a span's label never sits over the
// full game's numbers unmarked
let pending: string | null = $state(null);
// the span that last failed to load, for the line that says so. Going back to "all" keeps it: a failed phone pick does
// that itself (the effect below)
let failed: string | null = $state(null);
/** Show `span`, loading it first if this page left it out. False when it could not be shown. */
async function pick(span: string): Promise<boolean> {
    wanted = span;
    if (span !== "all") failed = null;
    if (span !== "all" && !spans[span]) {
        if (!spansUrl || !availableSpans.some((s) => s!.key === span)) { pending = null; return false; }
        pending = span;
        try {
            await loadSpans();
        } catch (e) {
            console.warn(e);
            if (wanted === span) failed = span;
            return false;
        } finally {
            if (pending === span) pending = null;
        }
        if (wanted !== span || !spans[span]) return false;
    }
    pending = null;
    selectedSpan = span;
    return true;
}

// ESPN's college box counts a sack as a rush (attempt and lost yards, the NCAA convention) where
// the advanced box counts it as a dropback, so the two tables' rushes and rush yards differ;
// the caption says why. The NFL box keeps sacks out of rushing, so its caption stays bare.
const espnCaption = $derived(league === 'cfb' ? "From ESPN's box score, which counts sacks as rushes." : "From ESPN's box score.");

async function onChangeSpan(e: Event) {
    const select = e.target as HTMLSelectElement;
    const asked = select.value;
    // a span that could not load: the select goes back to what the tables show, unless a later pick has taken over
    if (!(await pick(asked)) && wanted === asked && select.value === asked) select.value = selectedSpan;
}

// the phone bar (GamePhoneLayout.astro) owns the span on phones: it announces each pick, and one made before this
// island hydrated is on window.gopSpan
$effect(() => {
    if (!phoneTabs) return;
    const follow = (span: unknown) => {
        if (typeof span !== 'string' || !(span === 'all' || spans[span] || (spansUrl && spanKeys?.includes(span)))) return;
        pick(span).then((ok) => {
            // a span that could not load: the bar (and the player windows it drives) go back to what Team Stats shows
            const bar = document.getElementById('gp-span') as HTMLSelectElement | null;
            if (!ok && wanted === span && bar && bar.value === span) {
                bar.value = selectedSpan;
                bar.dispatchEvent(new Event('change'));
            }
        });
    };
    // untracked: a span load reassigns `spans`, which must not re-run this effect and re-apply an old bar pick
    untrack(() => follow((window as any).gopSpan));
    const onSpan = (e: Event) => follow((e as CustomEvent).detail);
    document.addEventListener('gop:span', onSpan);
    return () => document.removeEventListener('gop:span', onSpan);
});

</script>
<div class="d-flex flex-wrap gap-2 align-items-center mb-2 mt-1">
    <label class="text-small text-muted" for="span-stats">Show only</label>
    <select id="span-stats" aria-label="Show only this period of metrics" class="form-select form-select-sm" style="width:auto;min-width:250px" onchange={onChangeSpan}>
        <option value="all" selected={"all" == selectedSpan}>Game</option>
        {#each availableSpans as s}
        <option value={s.key} selected={s.key == selectedSpan}>{s.label}</option>
        {/each}
    </select>
    {#if nonGarbage && selectedSpan == "all"}
    <div class="d-flex flex-wrap gap-1" role="group" aria-label="Plays counted">
        <button type="button" class="btn btn-sm btn-outline-secondary" class:active={!garbageOut} aria-pressed={!garbageOut} onclick={() => (garbageOut = false)}>All</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" class:active={garbageOut} aria-pressed={garbageOut} title="Leaves out plays run with the margin past 43, 37, 27 and 21 points in the first to fourth quarters (overtime uses the fourth's)" onclick={() => (garbageOut = true)}>Non-garbage</button>
    </div>
    {/if}
    {#if byPeriod}{@render periodButton('d-none d-md-inline-block')}{/if}
</div>
{#snippet periodButton(cls: string)}
    <button type="button" class="btn btn-sm btn-outline-secondary {cls}" aria-haspopup="dialog" aria-controls="period-matrix" data-period-matrix-open data-flag="quarter-heat-matrix">By period</button>
{/snippet}
{#snippet officialBox()}
    {#if officialTeam && selectedSpan == "all" && !showingNonGarbage}
    <TeamMetricsTable
        title="Box Score"
        phoneTab={tab("box")}
        league={league}
        teamKey='pos_team'
        teamIds={teamIds}
        season={season}
        columns={OFFICIAL_TEAM_ROWS.map(([k]) => `official.${k}`)}
        box={{ official: officialTeam }}
        useSuffix={false}
        decimalPoints={0}
        caption={officialTeam.some((r: any) => OFFICIAL_TEAM_ROWS.some(([k]) => r[k]?.pbp)) ? `${espnCaption} *Counted from the play-by-play${league === 'cfb' && officialTeam.some((r: any) => r.rushes?.pbp || r.rush_yards?.pbp) ? ', where a sack is a dropback, not a rush' : ''}.` : espnCaption}
    />
    {:else if officialTeam}
    <!-- ESPN publishes no quarter, half or non-garbage box: say so rather than let the table vanish -->
    <p class="text-muted text-small official-box-note">Box Score: full game only (ESPN's box has no quarter, half or non-garbage split).</p>
    {/if}
{/snippet}
{#if failed}<p class="text-muted text-small" role="status" data-span-failed>{availableSpans.find((s) => s!.key === failed)?.label} team stats didn't load, so these are the full game's. Pick it again, or reload the page.</p>{/if}
<div class="row" aria-busy={pending ? 'true' : undefined} style:opacity={pending ? '0.5' : undefined}>
    <div class="col-md-4 ms-sm-auto col-lg-4">
        <!-- a phone stacks the columns, so the familiar Box Score leads there (#540 review); from md up it heads column 2 -->
        <div class="d-md-none" data-ptab={tab("box")}>{@render officialBox()}</div>
        {#if byPeriod}
        <!-- from md up it sits in the "Show only" row above, so the three columns' headings stay level. The class goes on the button: the
             phone layout lifts the "box" blocks without .d-md-none to the top (GamePhoneStyles.astro), this one with the Binion box -->
        <div data-ptab={tab("box")}>{@render periodButton('d-md-none mb-2')}</div>
        {/if}
        <BinionBoxScore phoneTab={tab("box")} season={season} advancedBoxScore={selectedBoxScore} percentiles={percentiles} league={league} span={showingNonGarbage ? "non-garbage" : selectedSpan} runRows={runRows} />
        <TeamMetricsTable
            title="Expected Points"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "team.EPA_plays",
                    "team.EPA_overall_total",
                    "team.EPA_overall_offense",
                    "team.EPA_special_teams",
                    "team.EPA_penalty"
                ]
            }
            box={selectedBoxScore}
            useSuffix={true}
            decimalPoints={2}
            caption='Totals may not add up due to plays fitting in multiple categories (e.g. a penalty on a punt).'
        />
        <TeamMetricsTable 
            title="Production"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "team.scrimmage_plays",
                    "team.off_yards",
                    "team.yards_per_play",
                    "team.EPA_overall_off",
                    "team.EPA_per_play",
                    "team.passes",
                    "team.pass_yards",
                    "team.yards_per_pass",
                    "team.EPA_passing_overall",
                    "team.EPA_passing_per_play",
                    "team.rushes",
                    "team.rush_yards",
                    "team.yards_per_rush",
                    "team.EPA_rushing_overall",
                    "team.EPA_rushing_per_play"
                ]
            }
            box={selectedBoxScore}
            useSuffix={true}
            decimalPoints={2}
            caption="Yards is net of the yards lost on sacks. Passes include sacks, but pass Yards leave out what a sack lost, so pass + rush Yards can add up to more than Yards."
        />
        <TeamMetricsTable 
            title="Rushing"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "team.scrimmage_plays",
                    "team.rushes",
                    "team.rushing_power",
                    "team.rushing_power_success",
                    "team.rushing_stuff",
                    "team.rushing_stopped",
                    "team.rushing_opportunity",
                    "team.line_yards",
                    "team.line_yards_per_carry",
                    "team.rushing_highlight_yards",
                    "team.rushing_highlight_yards_per_opp"
                ]
            }
            box={selectedBoxScore}
            useSuffix={true}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Special Teams"
            phoneTab={tab("st")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "st_team.fg_attempts",
                    "st_team.kickoff_touchback_rate",
                    "st_team.kickoff_return_avg_allowed",
                    "st_team.punt_net_avg",
                    "st_team.kick_return_avg",
                    "st_team.punt_blocks_by",
                    "st_team.fg_blocks_by"
                ]
            }
            box={selectedBoxScore}
            useSuffix={false}
            decimalPoints={0}
        />
    </div>
    <div class="col-md-4 ms-sm-auto col-lg-4">
        <!-- top of column 2 from md up: beside the Binion box, which keeps Expected Points directly under it (G20) -->
        <div class="d-none d-md-block">{@render officialBox()}</div>
        <TeamMetricsTable
            title="Explosiveness"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "team.EPA_plays",
                    "team.scrimmage_plays",
                    "team.EPA_explosive",
                    "team.EPA_explosive_passing",
                    "team.EPA_explosive_rushing",
                    "team.EPA_non_explosive",
                    "team.EPA_non_explosive_per_play",
                    "team.EPA_non_explosive_passing",
                    "team.EPA_non_explosive_passing_per_play",
                    "team.EPA_non_explosive_rushing",
                    "team.EPA_non_explosive_rushing_per_play"
                ]
            }
            box={selectedBoxScore}
            useSuffix={true}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Success"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "situational.EPA_success",
                    "situational.EPA_success_pass",
                    "situational.EPA_success_rush",
                    "situational.EPA_success_standard_down",
                    "situational.EPA_success_passing_down",
                    "situational.EPA_success_early_down",
                    "situational.EPA_success_late_down",
                    "situational.EPA_middle_8_success",
                ]
            }
            box={{
                situational: selectedBoxScore.situational
            }}
            useSuffix={true}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Early Downs"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "situational.early_downs",
                    "situational.early_down_first_down",
                    "situational.EPA_early_down",
                    "situational.EPA_early_down_per_play",
                    "situational.early_down_pass",
                    "situational.early_down_rush",
                    "situational.EPA_success_early_down_pass",
                    "situational.EPA_success_early_down_rush",
                ]
            }
            box={{
                situational: selectedBoxScore.situational
            }}
            useSuffix={true}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Late Downs"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "situational.late_downs",
                    "situational.EPA_late_down",
                    "situational.EPA_late_down_per_play",
                    "situational.late_down_pass",
                    "situational.late_down_rush",
                    "situational.EPA_success_late_down_pass",
                    "situational.EPA_success_late_down_rush",
                    // "situational.late_down_avg_distance",

                    "team_usage.third_down_opportunities",
                    "team_usage.third_down_conversions",
                    "team_usage.third_down_expected",
                ]
            }
            box={{
                situational: selectedBoxScore.situational,
                team_usage: selectedBoxScore.team_usage
            }}
            useSuffix={true}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Middle 8"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "situational.middle_8",
                    "situational.EPA_middle_8",
                    "situational.EPA_middle_8_per_play",
                    "situational.middle_8_pass",
                    "situational.middle_8_rush",
                    "situational.EPA_middle_8_success_pass",
                    "situational.EPA_middle_8_success_rush"
                ]
            }
            box={{
                situational: selectedBoxScore.situational
            }}
            useSuffix={true}
            decimalPoints={2}
        />
    </div>
    <div class="col-md-4 ms-sm-auto col-lg-4">
        <TeamMetricsTable 
            title="Drives"
            phoneTab={tab("drives")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "drives.drives",
                    "drives.avg_field_position",
                    "drives.avg_start_ep",
                    "drives.plays_per_drive",
                    "drives.yards_per_drive",
                    "drives.drive_total_gained_yards_rate",

                    "team_usage.so_trips",
                    "team_usage.so_touchdown_rate",
                    "team_usage.so_points_per_trip",
                    "team_usage.so_success_rate",
                    "team_usage.so_epa_per_play",

                    "team_usage.rz_trips",
                    "team_usage.rz_touchdown_rate",
                    "team_usage.rz_points_per_trip",
                    "team_usage.rz_success_rate",
                    "team_usage.rz_epa_per_play",

                    "drive_scripting.scripted.drives",
                    "drive_scripting.scripted.success_rate",
                    "drive_scripting.scripted.epa_per_play",
                    "drive_scripting.scripted.points_per_drive",

                    "drive_scripting.non_scripted.drives",
                    "drive_scripting.non_scripted.success_rate",
                    "drive_scripting.non_scripted.epa_per_play",
                    "drive_scripting.non_scripted.points_per_drive",
                ]
            }
            box={{
                drives: selectedBoxScore.drives,
                team_usage: selectedBoxScore.team_usage,
                drive_scripting: selectedBoxScore.drive_scripting
            }}
            useSuffix={false}
            decimalPoints={2}
        />
        <TeamMetricsTable 
            title="Defensive"
            phoneTab={tab("advanced")}
            league={league}
            teamKey='def_pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "defensive.scrimmage_plays",
                    "defensive.drive_stopped_rate",
                    "defensive.havoc_total",
                    "defensive.havoc_total_pass",
                    "defensive.havoc_total_rush",
                    "defensive.TFL",
                    "defensive.TFL_pass",
                    "defensive.TFL_rush",
                    "defensive.sacks",
                    "defensive.pass_breakups",
                    "defensive.def_int",
                    "defensive.fumbles"
                ]
            }
            box={{
                defensive: selectedBoxScore.defensive
            }}
            useSuffix={true}
            decimalPoints={0}
        />
        <TeamMetricsTable 
            title="Turnovers"
            phoneTab={tab("drives")}
            league={league}
            teamKey='pos_team'
            teamIds={teamIds}
            season={season}
            columns={
                [
                    "turnover.turnovers",
                    "turnover.total_fumbles",
                    "turnover.fumbles_lost",
                    "turnover.fumbles_recovered",
                    "turnover.Int",
                    "turnover.turnover_margin",
                    "turnover.expected_turnovers",
                    "turnover.expected_turnover_margin",
                    "turnover.turnover_luck"
                ]
            }
            box={{
                turnover: selectedBoxScore.turnover
            }}
            useSuffix={false}
            decimalPoints={2}
        />
    </div>
</div>