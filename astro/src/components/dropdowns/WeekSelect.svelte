<script>
    // TFD-1 ('weekly-leaders', college only): the Week select beside PlayerMetricDropdown on /year/N/players[/category].
    // "Season" is the season board; "Week N" is ?week=N, that week's board. The sort and any conference / tier filter carry over.
    import { leaguePath } from "../../utils/league";
    import { filterSearch } from "../../utils/conferenceFilter";

    const { season, category, metric, weeks, week = null, filter = null, league = 'cfb' } = $props()

    function onChange(e) {
        const keep = filter ? filterSearch(filter.conference, filter.tier) : '';
        window.location = leaguePath(league, `/year/${season}/players/${category}?sort=${metric}${keep}${e.target.value ? `&week=${e.target.value}` : ''}`);
    }
</script>
<form class="mb-0 mb-sm-3 d-flex justify-content-xs-start justify-content-md-end">
    <div class="row">
        <div class="col-auto mb-3 mb-sm-0">
            <select class="form-select form-select-md" aria-label="Week" onchange={onChange}>
                <option value="" selected={!week}>Season</option>
                {#each weeks as w}
                    <option value={w} selected={week == w}>Week {w}</option>
                {/each}
            </select>
        </div>
    </div>
</form>
