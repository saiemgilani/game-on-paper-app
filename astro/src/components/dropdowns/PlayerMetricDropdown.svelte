<script>
    import { toTitleCase } from "../../utils/misc";
    import { SDV_PLAYER_METRIC_CATEGORIES, allTimeMetrics, playerMetricsFor, sortableMetrics } from "../../utils/constants";
    import { LEAGUES, leaguePath } from "../../utils/league";
    import { filterChoice, filterChoiceSearch, filterSearch } from "../../utils/conferenceFilter";
    import { keepPreviewSurface } from "../../utils/preview";
    import { track } from "../../utils/track";

    // `league` is passed by the SSR page (Astro.locals.league); cfb default
    // keeps every existing caller unchanged. `allTime` offers the all-time board
    // (the 'all-time-leaderboards' flag, read by the page); a null season is that board.
    // `filter` (ACC-2026-0092, the 'leaderboard-conference-filter' flag, college only) adds the
    // conference / Power / Group select: { conferences, conference, tier, tierLabels }.
    // `weekly` (TFD-1, the 'weekly-leaders' flag, college only; its Week select is WeekSelect.svelte): { week, metrics },
    // a week board's week and its { key: { title } } metrics, which replace the season metrics in the Metric select.
    // `consistency` (TFD-5g, the 'leaderboard-consistency' flag, read by the page) adds the season boards' consistency metrics.
    // `box` (ACC-2026-0450, the 'player-box-columns' flag, read by the page) adds the box-score metrics a board can sort by.
    // `classSearch` (ACC-2026-0118, the 'leaderboard-class-filter' flag; the page renders the Class select itself): the
    // season board's `&class=<fr|so|jr|sr>`, kept across a season, category, metric or filter change.
    // `allTimeMark`: ' (Plus)' after All-Time once Plus gates that board (utils/plus.ts plusMark), as in the Header.
    // `compact` ('leaderboards-v2', season boards): shorter placeholders, which set a select's width, so the menus share lines on a phone
    const { season, category, metric, league = 'cfb', allTime = false, filter = null, weekly = null, consistency = false, box = false, classSearch = '', keepSearch = '', allTimeMark = '', compact = false, main = null } = $props()
    const seasons = $derived(LEAGUES[league].seasons);
    const ALL_TIME = 'all-time';
    // All-Time leads the seasons, or closes them once Plus gates it
    const listed = $derived(allTime && allTimeMark ? [...seasons, ALL_TIME] : seasons);
    // the filter select's value: '' (All FBS), tier:p4 / tier:g6 or conference:<slug>
    const choice = $derived(filter ? filterChoice(filter.conference, filter.tier) : '');

    // one select, so a conference and a tier are never both set (?conference= or ?tier=)
    // a week board keeps its week across a category, metric or filter change; a season change drops it
    const weekSearch = (s) => (weekly?.week && s == season ? `&week=${weekly.week}` : '');

    function navigate(path) {
        window.location.href = keepPreviewSurface(leaguePath(league, path) + keepSearch, window.location.pathname);
    }

    function onChangeFilter(e) {
        track('Leaderboard Filter');
        navigate(`/year/${season}/players/${category}?sort=${metric}${filterChoiceSearch(e.target.value)}${classSearch}${weekSearch(season)}`);
    }

    function onChangeSeason(e) {
        onChangeValue(e.target.value, category, metric)
    }

    function onChangeCategory(e) {
        onChangeValue(season, e.target.value, metric)
    }

    function onChangeMetric(e) {
        onChangeValue(season, category, e.target.value)
    }

    function onChangeValue(s, c, m) {
		// the all-time board has no filter, so it drops one; a season board keeps it
		const keep = filter ? filterSearch(filter.conference, filter.tier) : '';
		navigate((s === ALL_TIME || s === null) ? `/all-time/players/${c}?sort=${m}` : `/year/${s}/players/${c}?sort=${m}${keep}${classSearch}${weekSearch(s)}`);
    }

</script>
<form class="mb-0 mb-sm-3 d-flex justify-content-xs-start justify-content-md-end">
    <div class="row flex-lg-nowrap">
        <div class={compact ? "col-auto mb-3" : "col-lg-auto mb-3"}>
            <select class="form-select form-select-md" aria-label="Season" onchange={onChangeSeason}>
				<option value="-1" disabled>{compact ? "Season" : "Choose Season..."}</option>
				{#if allTime && !allTimeMark}
					<option value={ALL_TIME} selected={season == null}>All-Time</option>
				{/if}
				{#each listed as s}
					<option value={s} selected={(season == s) || (s === ALL_TIME && season == null)}>{s === ALL_TIME ? `All-Time${allTimeMark}` : s}</option>
				{/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Category" onchange={onChangeCategory}>
                <option value="-1" disabled>{compact ? "Category" : "Choose Category..."}</option>
                {#each Object.keys(SDV_PLAYER_METRIC_CATEGORIES) as s}
					<option value={s} selected={(category == s)}>{toTitleCase(s)}</option>
				{/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Metric" onchange={onChangeMetric}>
                <option value="-1" disabled>{compact ? "Metric" : "Choose Metric..."}</option>
                {#each Object.keys(SDV_PLAYER_METRIC_CATEGORIES) as c}
					{#if category == c}
                    <optgroup label={toTitleCase(c)}>
                        {#each Object.entries(weekly?.week ? weekly.metrics : sortableMetrics(allTime && season == null ? allTimeMetrics(c, league, box) : playerMetricsFor(c, consistency, box))).filter(([key]) => !main || weekly?.week || main[c].includes(key)) as [key, m]}
                            <option value={key} selected={(metric == key)}>{m.title}</option>
                        {/each}
                    </optgroup>
                    {/if}
				{/each}
            </select>
        </div>
    </div>
</form>
{#if filter}
<form class="mb-0 mb-sm-3 d-flex justify-content-xs-start justify-content-md-end">
    <div class="row">
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Conference or Power / Group" onchange={onChangeFilter}>
                <option value="" selected={choice == ''}>All FBS</option>
                <optgroup label="Power / Group">
                    <option value="tier:p4" selected={choice == 'tier:p4'}>{filter.tierLabels.p4}</option>
                    <option value="tier:g6" selected={choice == 'tier:g6'}>{filter.tierLabels.g6}</option>
                </optgroup>
                <optgroup label="Conference">
                    {#each filter.conferences as o}
                        <option value={`conference:${o.slug}`} selected={choice == `conference:${o.slug}`}>{o.name}</option>
                    {/each}
                </optgroup>
            </select>
        </div>
    </div>
</form>
{/if}