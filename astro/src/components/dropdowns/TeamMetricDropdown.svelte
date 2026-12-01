<script>
    import { SDV_TEAM_METRIC_CATEGORIES } from "../../utils/constants";
    import { toTitleCase, modifyMetricForCategory } from "../../utils/misc";
    import { LEAGUES, leaguePath, teamCategoriesFor } from "../../utils/league";
    import { filterSearch } from "../../utils/conferenceFilter";

    // `league` is passed by the SSR page (Astro.locals.league); cfb default
    // keeps every existing caller unchanged.
    // `filter` (ACC-2026-0092, the 'leaderboard-conference-filter' flag, college only) adds the
    // conference and Power / Group selects: { conferences, conference, tier, tierLabels }.
    const { season, category, metric, onChangeValue, league = 'cfb', filter = null } = $props()
    const seasons = LEAGUES[league].seasons;
    // the shared three plus this league's extras (rbsdm-style nfl categories)
    const extraCategories = teamCategoriesFor(league).filter((c) => !['differential', 'offensive', 'defensive'].includes(c));

    function onChangeSeason(e) {
        onChangeValueWrapper(e.target.value, category, metric)
    }

    function onChangeCategory(e) {
        onChangeValueWrapper(season, e.target.value, metric)
    }

    function onChangeMetric(e) {
        onChangeValueWrapper(season, category, e.target.value)
    }

    function onChangeValueWrapper(s, c, m) {
        m = modifyMetricForCategory(c, m)

		if (onChangeValue) {
            onChangeValue(s, c, m)
        } else {
            const keep = filter ? filterSearch(filter.conference, filter.tier) : '';
            window.location = leaguePath(league, `/year/${s}/teams/${c}?sort=${m}${keep}`);
        }
    }

    // picking a conference clears the tier and the other way round
    function onChangeConference(e) {
        window.location = leaguePath(league, `/year/${season}/teams/${category}?sort=${metric}${filterSearch(e.target.value, '')}`);
    }

    function onChangeTier(e) {
        window.location = leaguePath(league, `/year/${season}/teams/${category}?sort=${metric}${filterSearch('', e.target.value)}`);
    }

    let optGroupMap = {};
    for (const [c, metrics] of Object.entries(SDV_TEAM_METRIC_CATEGORIES)) {
        if (category != c) {
            continue;
        }
        for (const [key, title] of Object.entries(metrics)) {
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

            if (!Object.keys(optGroupMap).includes(subcat)) {
                optGroupMap[subcat] = []
            }
            optGroupMap[subcat].push([key, title])
        }
    }

</script>
<form class="mb-0 mb-sm-3 d-flex justify-content-xs-start justify-content-md-end" id="dropdown-form">
    <div class="row">
        <div class="col-lg-auto mb-3">
            <select class="form-select form-select-md" aria-label="Season" onchange={onChangeSeason}>
				<option value="-1" disabled>Choose Season...</option>
				{#each seasons as s}
					<option value={s} selected={(season == s)}>{s}</option>
				{/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Category" onchange={onChangeCategory}>
                <option value="-1" disabled>Choose Category...</option>
                <option value="differential" selected={(category == 'differential')}>Net Statistics</option>
                <option value="offensive" selected={(category == 'offensive')}>Offensive</option>
                <option value="defensive" selected={(category == 'defensive')}>Defensive</option>
                {#each extraCategories as c}
                <option value={c} selected={(category == c)}>{toTitleCase(c.replace('-', ' '))}</option>
                {/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Metric" onchange={onChangeMetric}>
                <option value="-1" disabled>Choose Metric...</option>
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
            <select class="form-select form-select-md" aria-label="Conference" onchange={onChangeConference}>
                <option value="" selected={!filter.conference}>All Conferences</option>
                {#each filter.conferences as o}
                    <option value={o.slug} selected={filter.conference == o.slug}>{o.name}</option>
                {/each}
            </select>
        </div>
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Power or Group of conferences" onchange={onChangeTier}>
                <option value="" selected={!filter.tier}>All FBS</option>
                <option value="p4" selected={filter.tier == 'p4'}>{filter.tierLabels.p4}</option>
                <option value="g6" selected={filter.tier == 'g6'}>{filter.tierLabels.g6}</option>
            </select>
        </div>
    </div>
</form>
{/if}
