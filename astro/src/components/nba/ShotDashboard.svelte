<script lang="ts">
    // ACC-2026-0531 ('bball-shot-views'): Dashboard.svelte's six charts under one bar of controls. The view, bin size,
    // comparison and filters are the URL's `?shot_*=`, so a link opens the same charts and the team page's lineup chart reads them too.
    // ponytail: the panels repeat Dashboard.svelte's while the flag can be off; on promotion that file goes and this one stays
    import { untrack } from 'svelte';
    import type { Court } from '../../basketball/config';
    import type { LeagueContext } from '../../nba/dashboard';
    import { shootingLine } from '../../nba/data/aggregate';
    import type { PlaceholderLocation } from '../../nba/data/placeholder';
    import { fmtInt, fmtPct } from '../../nba/format';
    import {
        baselineOf, BIN_SIZES, buildShotView, COMPARISONS, DEFAULT_VIEW, filterViewShots, hasSize, isPackedLeague, isShotFiltered, rankOptions, seasonContext, SHOT_PARAM, SHOT_VIEWS, unpackLeague, unpackShots, withShotView,
        type BinSize, type Comparison, type PackedLeague, type PackedShots, type ShotView, type ShotViewSetup, type ShotViewState, type ViewShot,
    } from '../../nba/shotViews';
    import DistanceBars from './charts/DistanceBars.svelte';
    import ShootingSignature from './charts/ShootingSignature.svelte';
    import ShotViewChart from './charts/ShotViewChart.svelte';
    import SideChart from './charts/SideChart.svelte';
    import NbaPanel from './NbaPanel.svelte';
    let { shots, all, league, setup, court, placeholder = null, subject, subjectLabel = 'Player', none = 'No shots to chart.' }: {
        /** the shots to chart, before this bar's filters; a team's season comes packed */
        shots: ViewShot[] | PackedShots
        /** the full season behind `shots`, when the page has already narrowed them (the player page's games) */
        all?: ViewShot[]
        /** the league's context; packed on the team page, beside the season's shots */
        league: LeagueContext | PackedLeague; setup: ShotViewSetup; court?: Court; placeholder?: PlaceholderLocation | null; subject: string; subjectLabel?: 'Player' | 'Team'
        /** said in place of the charts when `shots` is empty before the filters */
        none?: string
    } = $props();

    // The current URL seeds the controls once. Later selections belong to the reader.
    const s: ShotViewState = $state(untrack(() => ({ ...setup.start })));
    const given = $derived(Array.isArray(shots) ? shots : unpackShots(shots));
    const season = $derived(all ?? given);
    const everyone = $derived(isPackedLeague(league) ? unpackLeague(league) : league);
    const kept = $derived(filterViewShots(given, s, setup.opponents));
    const against = $derived(s.vs === 'season' ? seasonContext(season, court, placeholder) : everyone);
    const data = $derived(buildShotView(kept, s, against, court, placeholder, s.vs === 'season' ? season : undefined));
    const line = $derived(shootingLine(kept));
    const versus = $derived(baselineOf(s.vs));
    const vsText = $derived(s.vs === 'season' ? 'the full season' : 'league');
    const ranks = $derived(setup.opponents ? rankOptions(setup.opponents.teams) : []);
    const views = Object.entries(SHOT_VIEWS) as [ShotView, string][];
    const sizes = Object.entries(BIN_SIZES) as [BinSize, { label: string }][];
    const comparisons = Object.entries(COMPARISONS) as [Comparison, string][];
    const changed = $derived((Object.keys(DEFAULT_VIEW) as (keyof ShotViewState)[]).some((k) => s[k] !== DEFAULT_VIEW[k]));

    $effect(() => {
        const next = withShotView(new URL(location.href), s);
        // a refused update (rate-limited replaceState) costs only the reload memory, never the charts
        if (next.href !== location.href) try { history.replaceState(history.state, '', next); } catch { /* the charts still follow */ }
        // the team page's lineup chart is a form with the same choices: keep them in step for its next Apply
        // (a menu this bar does not offer is the form's own: its other side can have garbage time where this one has none)
        const offered = (k: keyof ShotViewState) => (k === 'opp' ? setup.opponents !== null : k === 'garbage' ? setup.garbage : true);
        for (const k of (Object.keys(SHOT_PARAM) as (keyof ShotViewState)[]).filter(offered)) document.querySelectorAll<HTMLSelectElement>(`form select[name="${SHOT_PARAM[k]}"]`).forEach((el) => { el.value = s[k]; });
    });
</script>

<div class="d-flex flex-wrap gap-2 align-items-center mb-2" role="group" aria-label="Shot chart controls" data-shot-views data-flag="bball-shot-views">
    <div class="d-flex flex-wrap gap-1" role="group" aria-label="Shot chart view">
        {#each views as [v, label] (v)}
            <button type="button" class="btn btn-sm btn-outline-secondary" class:active={s.view === v} aria-pressed={s.view === v} onclick={() => (s.view = v)}>{label}</button>
        {/each}
    </div>
    <select class="form-select form-select-sm w-auto" aria-label="Bin size" disabled={!hasSize(s.view)} bind:value={s.size}>
        {#each sizes as [v, o] (v)}<option value={v}>{o.label}</option>{/each}
    </select>
    <select class="form-select form-select-sm w-auto" aria-label="Compare with" bind:value={s.vs}>
        {#each comparisons as [v, label] (v)}<option value={v}>{label}</option>{/each}
    </select>
    {#if ranks.length > 0}
        <select class="form-select form-select-sm w-auto" aria-label="Opponent rank" bind:value={s.opp}>
            <option value="">Every opponent</option>
            {#each ranks as b (b.board)}<optgroup label={`Opponent rank: ${b.board.toLowerCase()}`}>{#each b.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}</optgroup>{/each}
        </select>
    {/if}
    {#if setup.garbage}
        <select class="form-select form-select-sm w-auto" aria-label="Garbage time" bind:value={s.garbage}>
            <option value="">With garbage time</option><option value="out">Without garbage time</option><option value="only">Garbage time only</option>
        </select>
    {/if}
    {#if changed}<button type="button" class="btn btn-sm btn-outline-secondary" onclick={() => Object.assign(s, DEFAULT_VIEW)}>Reset</button>{/if}
</div>
<p class="small numeral mb-2" aria-live="polite" data-shot-views-line>
    {#if given.length === 0}{none}{:else if kept.length === 0}No shots match these filters.{:else}{fmtInt(line.makes)}/{fmtInt(line.attempts)} FG, {fmtPct(line.fgPct)} FG%, {fmtPct(line.efgPct)} eFG%{#if isShotFiltered(s)}{' '}<span class="text-muted">({fmtInt(kept.length)} of {fmtInt(given.length)} shots)</span>{/if}{/if}
</p>
{#if kept.length > 0}
    <!-- data-shot-link: hovering a distance on one chart marks it on the others (nba/charts/link.ts) -->
    <div class="row g-3" data-shot-link>
        <div class="col-12 col-md-6"><NbaPanel id="nba-hex" title="Shot chart"><ShotViewChart hex={data.hex} dots={data.dots} show={s} title={`${subject} shot chart`} /></NbaPanel></div>
        <div class="col-12 col-md-6"><NbaPanel id="nba-signature" title="Shooting signature"><ShootingSignature data={data.signature} {versus} title={`${subject} FG% by distance vs ${vsText}`} /></NbaPanel></div>
        <div class="col-12 col-md-6"><NbaPanel id="nba-share" title="Shot proportion by distance"><DistanceBars data={data.bars} metric="share" {subjectLabel} {versus} title={`${subject} share of shots by distance vs ${vsText}`} /></NbaPanel></div>
        <div class="col-12 col-md-6"><NbaPanel id="nba-fg-distance" title="Field goal percentage by distance"><DistanceBars data={data.bars} metric="fgPct" {subjectLabel} {versus} title={`${subject} FG% by distance vs ${vsText}`} /></NbaPanel></div>
        <div class="col-12 col-md-6"><NbaPanel id="nba-side-share" title="Shooting frequency by side"><SideChart data={data.sides} metric="share" {versus} title={`${subject} share of shots from the shooter's right, centre and left`} /></NbaPanel></div>
        <div class="col-12 col-md-6"><NbaPanel id="nba-side-fg" title="Field goal percentage by side"><SideChart data={data.sides} metric="fgPct" {versus} title={`${subject} FG% from the shooter's right, centre and left`} /></NbaPanel></div>
    </div>
{/if}
