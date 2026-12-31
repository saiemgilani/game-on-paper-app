<script>
    import { SDV_TEAM_UNRANKED_COLUMNS, teamBoardColumns, teamCategoryFirstSeason } from "../../utils/constants";
    import { toTitleCase, modifyMetricForCategory } from "../../utils/misc";
    import { LEAGUES, leaguePath, teamCategoriesFor } from "../../utils/league";
    import { filterChoice, filterChoiceSearch, filterSearch } from "../../utils/conferenceFilter";
    import { keepPreviewSurface } from "../../utils/preview";
    import { track } from "../../utils/track";
    import { freeFirst } from "../../utils/freeFirst";

    // `league` is passed by the SSR page (Astro.locals.league); cfb default
    // keeps every existing caller unchanged.
    // `filter` (ACC-2026-0092, the 'leaderboard-conference-filter' flag, college only) adds the
    // conference / Power / Group select: { conferences, conference, tier, tierLabels }.
    // `flaggedCategories` (CFBE-1g): the preview-flagged categories this viewer has on (routes/leaderboards.ts
    // flaggedTeamCategories); the page passes it only when non-empty, so a viewer without one gets today's props.
    // `siteRanked` (G25, 'deserved-wins-sort'): the unranked columns the board ranks itself, offered as a sort; passed only
    // when non-empty, like flaggedCategories
    // `plusCategories`: the flagged categories Plus gates for this viewer (utils/plus.ts plusMark), marked ' (Plus)' like the chart
    // builder's Plus options; the page passes it only when non-empty
    // Only authenticated admin overrides persist when the user replaces or clears a filter.
    // `compact` ('leaderboards-v2', season boards): shorter placeholders, which set a select's width, so the menus share lines on a phone
    const { season, category, metric, onChangeValue, league = 'cfb', filter = null, flaggedCategories = [], siteRanked = [], plusCategories = [], nflConference = '', keepSearch = '', compact = false, main = null } = $props()
    // a flagged board starts at its producer's floor (college position defense, NFL deserved wins); an earlier year is its 404
    const firstSeason = (c) => teamCategoryFirstSeason(c, league) ?? 0;
    const seasons = $derived(LEAGUES[league].seasons.filter((s) => s >= firstSeason(category)));
    // the shared three plus this league's extras (rbsdm-style nfl categories)
    const extraCategories = $derived(teamCategoriesFor(league).filter((c) => !['differential', 'offensive', 'defensive'].includes(c)).concat(flaggedCategories));
    // the Plus boards below the free ones
    const listed = $derived(freeFirst(extraCategories, (c) => plusCategories.includes(c)));

    function onChangeSeason(e) {
        onChangeValueWrapper(e.target.value, category, metric)
    }

    function onChangeCategory(e) {
        onChangeValueWrapper(Math.max(season, firstSeason(e.target.value)), e.target.value, metric)
    }

    function onChangeMetric(e) {
        onChangeValueWrapper(season, category, e.target.value)
    }

    function navigate(s, c, m, filters) {
        const href = leaguePath(league, `/year/${s}/teams/${c}?sort=${m}${filters}${keepSearch}`);
        window.location.href = keepPreviewSurface(href, window.location.pathname);
    }

    function onChangeValueWrapper(s, c, m) {
        m = modifyMetricForCategory(c, m, league)

		if (onChangeValue) {
            onChangeValue(s, c, m)
        } else {
            navigate(s, c, m, filter ? filterSearch(filter.conference, filter.tier) : filterSearch(nflConference));
        }
    }

    // one select, so a conference and a tier are never both set (?conference= or ?tier=);
    // its value is '' (All FBS), tier:p4 / tier:g6 or conference:<slug>
    const choice = $derived(filter ? filterChoice(filter.conference, filter.tier) : '');
    function onChangeFilter(e) {
        track('Leaderboard Filter');
        navigate(season, category, metric, filterChoiceSearch(e.target.value));
    }

    const optGroupMap = $derived.by(() => {
        const groups = {};
        const c = category;
        // the league's own columns (constants.ts teamBoardColumns: a college board on an NFL slug, the NFL drive board without fei_*)
        for (const [key, title] of Object.entries(teamBoardColumns(c, league) ?? {})) {
            // shown on the board, but with no producer rank it is never the sort (CFBE-5g) unless the board ranks it (G25)
            if (SDV_TEAM_UNRANKED_COLUMNS.includes(key) && !siteRanked.includes(key)) continue;
            if (main && !main.includes(key)) continue; // a reader without Plus: the board's main columns (utils/plus.ts)
            let subcat = "other"
            if (key.includes("_pass")) {
                subcat = "passing"
            } else if (key.includes("_rush")) {
                subcat = "rushing"
            } else if (key == "havoc_off" || key == "havoc_def") {
                subcat = "other"
            } else if (key.includes("_off") || key.includes("_def")) {
                subcat = "overall"
            }
            // TFD-2g: every column is what a defense allowed (rb_rush_yards_per_carry_allowed would land in "rushing")
            if (c == "position-defense") subcat = "allowed"
            // the special teams board's values belong to no phase of offense or defense: one group under its own name
            if (c == "special-teams") subcat = "special teams"

            if (!Object.keys(groups).includes(subcat)) {
                groups[subcat] = []
            }
            groups[subcat].push([key, title])
        }
        return groups;
    });

</script>
<form class="mb-0 mb-sm-3 d-flex justify-content-xs-start justify-content-md-end" id="dropdown-form">
    <div class="row">
        <div class={compact ? "col-auto mb-3" : "col-lg-auto mb-3"}>
            <select class="form-select form-select-md" aria-label="Season" onchange={onChangeSeason}>
				<option value="-1" disabled>{compact ? "Season" : "Choose Season..."}</option>
				{#each seasons as s}
					<option value={s} selected={(season == s)}>{s}</option>
				{/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Category" onchange={onChangeCategory}>
                <option value="-1" disabled>{compact ? "Category" : "Choose Category..."}</option>
                <option value="differential" selected={(category == 'differential')}>Net Statistics</option>
                <option value="offensive" selected={(category == 'offensive')}>Offensive</option>
                <option value="defensive" selected={(category == 'defensive')}>Defensive</option>
                {#each listed as c}
                <option value={c} selected={(category == c)}>{toTitleCase(c.replace('-', ' '))}{plusCategories.includes(c) ? ' (Plus)' : ''}</option>
                {/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Metric" onchange={onChangeMetric}>
                <option value="-1" disabled>{compact ? "Metric" : "Choose Metric..."}</option>
                {#each Object.entries(optGroupMap) as [subcat, metrics]}
                    <optgroup label={toTitleCase(subcat)}>
                        {#each metrics as [key, title]}
                            <option value={key} selected={(metric == key)}>{title}</option>
                        {/each}
                    </optgroup>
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
