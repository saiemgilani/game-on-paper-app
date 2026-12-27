<script lang="ts">
    // The title paths island (/conferences/paths, 'cfb-title-paths'). The server renders the league with nothing picked, so one cached page serves
    // everyone; the picks live in the address (?picks=), read once the page is up. utils/titlePaths.ts holds the tiebreaks and the draws.
    import { onMount } from 'svelte';
    import { teamLogoSrc } from '../../utils/league';
    import { cleanTextForTeam } from '../../utils/misc';
    import { decodePaths, encodePaths, pathOdds, pickedStandings, titleTeams, type PathBoard, type PathPicks } from '../../utils/titlePaths';

    interface Props { board: PathBoard; abbrs: string[] }
    const { board, abbrs }: Props = $props();
    let picks = $state<PathPicks>({});
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    let team = $state(0);
    const names = $derived(board.teams.map((t) => cleanTextForTeam(t.name, t.id)));
    const tables = $derived(pickedStandings(board, picks));
    const finalists = $derived(titleTeams(tables));
    const odds = $derived(pathOdds(board, picks));
    const open = $derived(board.open.filter((g) => !(g.id in picks)).length);
    const weeks = $derived([...new Set(board.open.map((g) => g.week))]);
    const played = $derived(board.open.filter((g) => g.actual !== null));
    const pct = (p: number) => (p > 0 && p < 0.005 ? '<1%' : p < 1 && p >= 0.995 ? '>99%' : `${Math.round(p * 100)}%`);
    // the games that move the chosen team's chance the most; a point or two is the draws' own noise
    const rooting = $derived(Object.entries(odds.after).flatMap(([id, [home, away]]) => {
        if (!home || !away) return [];
        const g = board.open.find((x) => x.id === id)!, gain = home[team] - away[team];
        return Math.abs(gain) >= 0.03 ? [{ id, root: gain > 0 ? g.home : g.away, over: gain > 0 ? g.away : g.home, week: g.week, win: gain > 0 ? home[team] : away[team], lose: gain > 0 ? away[team] : home[team] }] : [];
    }).sort((a, b) => b.win - b.lose - (a.win - a.lose)));

    onMount(() => {
        picks = decodePaths(board, new URLSearchParams(window.location.search).get('picks'));
        href = window.location.href;
        ready = true;
    });
    function set(next: PathPicks) {
        picks = next;
        copied = 'no';
        const url = new URL(window.location.href);
        if (Object.keys(next).length) url.searchParams.set('picks', encodePaths(board, next)); else url.searchParams.delete('picks');
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    function choose(id: string, home: boolean) {
        const { [id]: was, ...rest } = picks;
        set(was === home ? rest : { ...rest, [id]: home });
    }
    async function copy() {
        try { await navigator.clipboard.writeText(href); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

{#snippet logo(i: number)}<img class={`team-logo-${board.teams[i].id} me-1`} width="20" height="20" src={teamLogoSrc('cfb', board.teams[i].id, false, 120)} loading="lazy" alt="" />{/snippet}
{#snippet label(i: number)}<span class="d-md-none">{abbrs[i]}</span><span class="d-none d-md-inline">{names[i]}</span>{/snippet}

<div id="title-paths" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-2">
        {#if played.length}<button type="button" class="btn btn-sm btn-outline-secondary" id="paths-actual" disabled={!ready} onclick={() => set(Object.fromEntries(played.map((g) => [g.id, g.actual!])))}>Use the real results</button>{/if}
        <button type="button" class="btn btn-sm btn-outline-secondary" id="paths-clear" disabled={!ready || !Object.keys(picks).length} onclick={() => set({})}>Clear</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="paths-copy" disabled={!ready || !Object.keys(picks).length} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2">Copy this link: {href}</p>{/if}
    <p id="paths-summary" aria-live="polite">
        {#if open === 0}With these results, {names[finalists[0]]} and {names[finalists[1]]} play for the title.
        {:else}{open} of {board.open.length} games open.{/if}
    </p>
    <div class="row">
        <section class="col-12 col-lg-6 mb-4" aria-labelledby="paths-standings-heading">
            <h2 class="fs-5" id="paths-standings-heading">Standings</h2>
            <table class="table table-sm align-middle" id="paths-standings">
                <thead><tr><th scope="col" class="text-center">Place</th><th scope="col" class="text-left">Team</th><th scope="col" class="text-center" title="League games, title game left out">W-L</th><th scope="col" class="text-center" title={board.divisions ? 'Chance to win the division' : 'Chance to finish in the top two'}>Title game</th><th scope="col" class="text-left d-none d-md-table-cell">Tie broken by</th></tr></thead>
                {#each tables as table, d}
                    <tbody data-division={board.divisions?.[d].name}>
                        {#if board.divisions}<tr><th scope="rowgroup" colspan="5" class="text-left">{board.divisions[d].name}</th></tr>{/if}
                        {#each table as line, i (line.team)}
                            <tr>
                                <td class="text-center numeral">{i + 1}</td>
                                <td class="text-left text-nowrap">{@render logo(line.team)}{@render label(line.team)}</td>
                                <td class="text-center numeral">{line.wins}-{line.losses}</td>
                                <td class="text-center numeral">{pct(odds.title[line.team])}</td>
                                <td class="text-left text-muted d-none d-md-table-cell">{line.by === 'record' ? '' : line.by === 'unbroken' ? 'our rating' : line.by}</td>
                            </tr>
                        {/each}
                    </tbody>
                {/each}
            </table>
        </section>
        <section class="col-12 col-lg-6 mb-4" aria-labelledby="paths-games-heading">
            <h2 class="fs-5" id="paths-games-heading">Games left</h2>
            {#each weeks as week}
                <h3 class="fs-6 mt-2 mb-1">Week {week}</h3>
                {#each board.open.filter((g) => g.week === week) as g (g.id)}
                    <div class="btn-group btn-group-sm d-flex mb-1" role="group" aria-label={`${names[g.away]} at ${names[g.home]}`} data-game={g.id}>
                        {#each [false, true] as home}
                            {@const i = home ? g.home : g.away}
                            <button type="button" class={['btn btn-outline-secondary path-side text-start', picks[g.id] === home && 'active']} aria-pressed={picks[g.id] === home} disabled={!ready} onclick={() => choose(g.id, home)}>{@render logo(i)}{home && !g.neutral ? 'at ' : ''}{@render label(i)}<span class="numeral float-end">{pct(home ? g.chance : 1 - g.chance)}</span></button>
                        {/each}
                    </div>
                {/each}
            {/each}
        </section>
    </div>
    {#if open > 0}
        <section class="mb-4" aria-labelledby="paths-rooting-heading">
            <h2 class="fs-5" id="paths-rooting-heading">Path to the Title Game</h2>
            <select id="paths-team" class="form-select form-select-sm w-auto mb-2" aria-label="Your team" disabled={!ready} value={team} onchange={(e) => { team = Number(e.currentTarget.value); }}>
                {#each names.map((name, i) => ({ name, i })).sort((a, b) => a.name.localeCompare(b.name)) as t (t.i)}<option value={t.i}>{t.name}</option>{/each}
            </select>
            {#if rooting.length}
                <div class="table-responsive">
                    <table class="table table-sm align-middle" id="paths-rooting">
                        <thead><tr><th scope="col" class="text-left">Week</th><th scope="col" class="text-left">Root for</th><th scope="col" class="text-left">Over</th><th scope="col" class="text-center" title={`${names[team]}'s chance of the title game if this happens`}>If so</th><th scope="col" class="text-center" title={`${names[team]}'s chance of the title game if it doesn't`}>If not</th></tr></thead>
                        <tbody>{#each rooting as r (r.id)}<tr><td class="text-left numeral">{r.week}</td><td class="text-left text-nowrap">{@render logo(r.root)}{@render label(r.root)}</td><td class="text-left text-nowrap">{@render logo(r.over)}{@render label(r.over)}</td><td class="text-center numeral">{pct(r.win)}</td><td class="text-center numeral">{pct(r.lose)}</td></tr>{/each}</tbody>
                    </table>
                </div>
            {:else}<p class="text-muted" id="paths-none">No open game changes {names[team]}'s chance by 3 points or more.</p>{/if}
        </section>
    {/if}
</div>

<style>
    .path-side { flex: 1 1 50%; min-width: 0; }
</style>
