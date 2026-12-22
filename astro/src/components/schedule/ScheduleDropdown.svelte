<script>
	import { GLOBAL_SCHEDULE_MAP, groupsForSeason } from '../../resources/schedule';
	import { LEAGUES, leaguePath, NFL_SEVENTEEN_GAME_SEASON, nflPostseasonWeeks } from '../../utils/league';

	// `league` is passed from SchedulePage (SSR knows Astro.locals.league);
	// it defaults to cfb so every existing caller is unchanged.
	const { season, week, seasontype, group, league = 'cfb' } = $props()
	const cfg = $derived(LEAGUES[league]);
	// cfb weeks come from the static schedule map (bowl/CFP weeks vary by
	// season); the nfl's is 17 or 18 regular weeks and ESPN's postseason weeks for the season (nflPostseasonWeeks).
	function weeksFor(s) {
		if (league === 'cfb') return GLOBAL_SCHEDULE_MAP[s] || [];
		const reg = Array.from({ length: (s >= NFL_SEVENTEEN_GAME_SEASON) ? 18 : 17 }, (_, i) => ({ type: 2, value: i + 1, label: `Week ${i + 1}`, detail: 'Regular Season' }));
		const post = nflPostseasonWeeks(s).map((label, i) => ({ type: 3, value: i + 1, label, detail: 'Postseason' }));
		return reg.concat(post);
	}
	let selectedSeason = $derived(String(season));
	let selectedSeasonWeeks = $derived({ value: weeksFor(selectedSeason) });
	let groupList = $derived(groupsForSeason(selectedSeason));
	// a conference the season lacks (a bookmarked ?group=, or a season change) would
	// submit a filter with no games while the select shows a different one
	const validGroup = (id) => groupList.some((g) => g.id == id) ? id : cfg.defaultGroup;
	// Keep the user's edit independent of the group list, which changes with the season.
	let requestedGroup = $derived(group);
	const selectedGroup = $derived(cfg.defaultGroup === null ? null : validGroup(requestedGroup || cfg.defaultGroup));
	let selectedWeek = $derived((week && seasontype) ? `${seasontype};${week}`: "-1;-1");


	function onChangeSeason(e) {
		const keepGroup = selectedGroup;
		selectedSeason = e.target.value;

		selectedWeek = "-1;-1"
		requestedGroup = validGroup(keepGroup);
	}

	function onSubmit(e) {
		e.preventDefault();

		var baseUrl = `/year/${selectedSeason}`
		if (selectedWeek != "-1;-1") {
			const cleanWeekItems = selectedWeek.split(';')
			const scheduleType = cleanWeekItems[0]
			const cleanWeek = cleanWeekItems[1]

			baseUrl += `/type/${scheduleType}/week/${cleanWeek}`
		}

		if (selectedGroup != null) {
			baseUrl += `?group=${selectedGroup}`;
		}

		window.location = leaguePath(league, baseUrl);
	}
</script>

<form class="form-picker mb-3">
    <div class="row">
        <div class="col-lg-auto mb-3">
            <select class="form-select form-select-lg" aria-label="Season" onchange={onChangeSeason}>
				<option value="-1" disabled>Choose Season...</option>
				{#each cfg.seasons as s}
					<option value={s} selected={(selectedSeason == s)}>{s}</option>
				{/each}
            </select>
        </div>
        <div class="col-lg-auto mb-3">
        <select class="form-select form-select-lg" id="weekSelect" aria-label="Week" onchange={(e) => selectedWeek = e.target.value}>
            <option value="-1;-1" selected={selectedWeek === "-1;-1"}>Choose Week...</option>
			{#each selectedSeasonWeeks.value as w}
				<option value={`${w.type};${w.value}`} selected={selectedWeek == `${w.type};${w.value}`}>{`${w.label} (${w.detail})`}</option>
			{/each}
        </select>
        </div>

		{#if cfg.defaultGroup !== null}
        <div class="col-lg-auto mb-3">
            <select class="form-select form-select-lg" aria-label="Division or conference" onchange={(e) => requestedGroup = e.target.value}>
				{#each groupList as g}
					<option value={g.id} selected={selectedGroup == g.id}>{g.name}</option>
				{/each}
            </select>
        </div>
		{/if}
        <div class="col-lg-auto mb-3">
            <button type="submit" class="btn btn-lg btn-primary" onclick={onSubmit}>View</button>
        </div>
    </div>
</form>
