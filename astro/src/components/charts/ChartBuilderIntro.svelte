<script lang="ts">
    import type { League } from '../../utils/league';

    let { league, seasonList, intro }: { league: League; seasonList: readonly (number | string)[]; /** 'compact-view' (utils/compactNote.ts) */ intro?: '' } = $props();
    const yearRange = $derived(seasonList.length > 1 ? `${seasonList[0]} to ${seasonList[seasonList.length - 1]}` : `${seasonList[0]}`);
</script>

<div class="col-lg-6 col-xs-12 mb-xs-3">
    <h1>Chart Builder</h1>
    <p class="m-0 text-muted"><strong>Available Seasons:</strong> {yearRange}{league === 'cfb' ? ' - Data shown is from FBS vs FBS games only.' : ''}</p>
    <p data-intro={intro} class="m-0 mb-2 text-muted text-small">Data from <a href="https://www.sportsdataverse.org">Sportsdataverse</a>, may differ from ESPN due to data availability/quality. Note: other than for Adj EPA/Play, metrics are <strong>not</strong> adjusted for quality of opponent or garbage time.</p>
    <p data-intro={intro} class="m-0 mb-2 text-muted text-small">Adj EPA/Play accounts for home-field advantage, quality of opponent, and garbage time.{league === 'cfb' ? ' Only considers FBS vs FBS games -- as a result, adj EPA/Play and normal EPA/Play numbers may differ significantly until all teams have played multiple FBS vs FBS games.' : ''}</p>
    <p data-intro={intro} class="m-0 mb-2 text-muted text-small">Note: this page is best viewed on desktop.</p>
</div>
