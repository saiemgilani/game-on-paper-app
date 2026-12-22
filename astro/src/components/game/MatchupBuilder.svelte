<script lang="ts">
    import type { TeamIndex } from "../../utils/teams";
    import { teamLogoUrl, leagueFromLocation, leaguePath } from '../../utils/league';
    import { cleanName, roundNumber, cleanField } from "../../utils/misc";
    import { keepPreviewSurface } from '../../utils/preview';

    // league comes from the page: this island is SSR'd (client:idle), where
    // leagueFromLocation() can only return the default
    // site: 'cfb-matchup-builder-v2' only (unset with the flag off), kept across a new pair of teams
    const { teamSeasons, homeTeamId, homeSeason, awayTeamId, awaySeason, projection, league = leagueFromLocation(), site } = $props();

    let selectedHomeTeamId = $derived(homeTeamId || "59")
    let selectedHomeSeason = $derived(homeSeason)  // the page defaults it (routes/matchup.ts)
    let availableHomeTeamSeasons = $derived(teamSeasons.filter((t: TeamIndex) => String(t.team_id) == String(selectedHomeTeamId)).flatMap((t: TeamIndex) => t.seasons))

    function onChangeHomeTeam(e: Event) {
        const oldTeamId = selectedHomeTeamId;
        selectedHomeTeamId = e.target.value;
        if (oldTeamId != selectedHomeTeamId) {
            selectedHomeSeason = Math.max(...availableHomeTeamSeasons)
        }
    }

    function onChangeHomeSeason(e: Event) {
        selectedHomeSeason = e.target.value;
    }


    let selectedAwayTeamId = $derived(awayTeamId || "52")
    let selectedAwaySeason = $derived(awaySeason)
    let availableAwayTeamSeasons = $derived(teamSeasons.filter((t: TeamIndex) => String(t.team_id) == String(selectedAwayTeamId)).flatMap((t: TeamIndex) => t.seasons))

    function onChangeAwayTeam(e: Event) {
        const oldTeamId = selectedAwayTeamId;
        selectedAwayTeamId = e.target.value;
        if (oldTeamId != selectedAwayTeamId) {
            selectedAwaySeason = Math.max(...availableAwayTeamSeasons)
        }
    }

    function onChangeAwaySeason(e: Event) {
        selectedAwaySeason = e.target.value;
    }

    let canGenerateMatchup = $derived(selectedAwaySeason && selectedAwayTeamId && selectedHomeTeamId && selectedHomeSeason)

    function onSubmit(e: Event) {
        e.preventDefault()
        const urlParams = new URLSearchParams({
            "awaySeason": selectedAwaySeason,
            "awayTeamId": selectedAwayTeamId,
            "homeSeason": selectedHomeSeason,
            "homeTeamId": selectedHomeTeamId,
            ...(site && site !== 'neutral' ? { site } : {})
        })
        window.location.href = keepPreviewSurface(leaguePath(league, `/game/matchup?${urlParams.toString()}`), window.location.pathname)
    }
</script>
<div class="container">
    <div class="row">
        <div class="col-12">
            <div class="mb-3 d-flex justify-content-center">
                <div class="col-xs-12 col-md-auto me-3">
                    <select class="form-select form-select-md mb-2" onchange={onChangeAwayTeam}>
                        <option value="-1" disabled>Team...</option>
                        {#each teamSeasons as s}
                            <option value={s.team_id} selected={(String(selectedAwayTeamId) == String(s.team_id))}>{cleanName(s)}</option>
                        {/each}
                    </select>
                    <select class="form-select form-select-md" onchange={onChangeAwaySeason}>
                        <option value="-1" disabled>Season...</option>
                        {#each availableAwayTeamSeasons as s}
                            <option value={s} selected={(String(selectedAwaySeason) == String(s))}>{s}</option>
                        {/each}
                    </select>
                </div>
                <div class="col-xs-12 col-md-auto text-center">
                    <button class="btn btn-md btn-primary" disabled={!canGenerateMatchup} onclick={onSubmit}>Generate</button>
                </div>
                <div class="col-xs-12 col-md-auto ms-3">
                    <select class="form-select form-select-md mb-2" onchange={onChangeHomeTeam}>
                        <option value="-1" disabled>Team...</option>
                        {#each teamSeasons as s}
                            <option value={s.team_id} selected={(String(selectedHomeTeamId) == String(s.team_id))}>{cleanName(s)}</option>
                        {/each}
                    </select>
                    <select class="form-select form-select-md" onchange={onChangeHomeSeason}>
                        <option value="-1" disabled>Season...</option>
                        {#each availableHomeTeamSeasons as s}
                            <option value={s} selected={(String(selectedHomeSeason) == String(s))}>{s}</option>
                        {/each}
                    </select>
                </div>
            </div>
        </div>
    </div>
    {#if projection}
    <div class="row mt-2" data-flag={league === 'nfl' ? 'nfl-pregame-projection' : undefined}>
        <div class="col-12 text-center">
            <p class="mb-0 fs-2"><strong>Projected Winner: <a href={leaguePath(league, `/team/${projection.team_id}`)}><img class={`img-fluid team-logo-${projection.team_id} me-1 align-middle`} width="50px" src={teamLogoUrl(league, projection.team_id, false)} alt={`ESPN team id ${projection.team_id}`}/></a>{cleanField(projection, "winner")}</strong></p>
            <p title={`Based on the two teams' Net Adj EPA/Play ${projection.site_label ?? 'at a neutral site'}. This projection is for fun -- please don't use this for anything important.`}>by {roundNumber(projection.margin, 2, 1)} pts ({roundNumber(projection.win_prob * 100, 2, 1)}%) {projection.site_label ?? 'at a neutral site'}</p>
            {#if projection.actual_games?.length === 1}
            <div class="d-flex justify-content-center">
                <div class="w-auto">
                    <div class="alert alert-primary" role="alert">
                    We found a game for this matchup! <a href={leaguePath(league, `/game/${projection.actual_games[0].game_id}`)}>Check out what actually happened.</a>
                    </div>
                </div>
            </div>
            {:else if projection.actual_games?.length > 1}
            <!-- these two played each other more than once that season, so every
                 meeting gets a link rather than an arbitrary one -->
            <div class="d-flex justify-content-center">
                <div class="w-auto">
                    <div class="alert alert-primary" role="alert">
                    {projection.actual_games.length} meetings that season:
                    <ul class="list-unstyled mb-0 mt-1">
                        {#each projection.actual_games as g}
                        <li><a href={leaguePath(league, `/game/${g.game_id}`)}>{g.label}</a></li>
                        {/each}
                    </ul>
                    </div>
                </div>
            </div>
            {/if}
        </div>
    </div>
    {/if}
</div>
