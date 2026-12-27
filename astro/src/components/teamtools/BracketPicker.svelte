<script lang="ts">
    // The bracket picker's island (/playoff/pick, 'cfb-bracket-picker'). The server renders it empty, so one cached page serves everyone; the
    // picks live in the address (?picks=), read once the page is up. utils/bracketPick.ts holds the rules.
    import { onMount } from 'svelte';
    import { smallTeamLogo } from '../../utils/league';
    import { choose, decodePicks, encodePicks, favorites, gameCount, oneIn, pickGames, pickOdds, waitingOn, type PickTeam, type Picks } from '../../utils/bracketPick';

    interface Props { season: number; teams: PickTeam[]; rounds: string[]; /** each finished game's winner, by seed */ results: Picks }
    const { season, teams, rounds, results }: Props = $props();
    const none = (): Picks => Array.from({ length: gameCount(teams.length) }, () => null);
    let picks = $state<Picks>(none());
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    const bySeed = $derived(new Map(teams.map((t) => [t.seed, t])));
    const games = $derived(pickGames(teams, picks));
    const made = $derived(games.filter((g) => g.pick !== null).length);
    const odds = $derived(pickOdds(games));
    const champion = $derived(games.at(-1)!.pick === null ? null : bySeed.get(games.at(-1)!.pick!)!);
    const graded = $derived(games.filter((g) => g.pick !== null && results[g.index] !== null));
    const right = $derived(graded.filter((g) => g.pick === results[g.index]).length);
    const pct = (p: number) => `${Math.round(p * 100)}%`;
    let href = $state('');

    onMount(() => {
        picks = decodePicks(teams, new URLSearchParams(window.location.search).get('picks'));
        href = window.location.href;
        ready = true;
    });
    function set(next: Picks) {
        picks = next;
        copied = 'no';
        const url = new URL(window.location.href);
        if (next.some((p) => p !== null)) url.searchParams.set('picks', encodePicks(next)); else url.searchParams.delete('picks');
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    async function copy() {
        try { await navigator.clipboard.writeText(href); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div id="bracket-picker" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" id="pick-favorites" disabled={!ready || made === games.length} onclick={() => set(favorites(teams, picks))}>Fill in the favorites</button>
        {#if results.some((r) => r !== null)}
            <button type="button" class="btn btn-sm btn-outline-secondary" id="pick-results" disabled={!ready} onclick={() => set([...results])}>{results.every((r) => r !== null) ? 'Show what happened' : 'Start from the results so far'}</button>
        {/if}
        <button type="button" class="btn btn-sm btn-outline-secondary" id="pick-clear" disabled={!ready || made === 0} onclick={() => set(none())}>Clear</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="pick-copy" disabled={!ready || made === 0} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2" id="pick-link">Copy this link: {href}</p>{/if}
    <p class="mb-2" id="pick-summary" aria-live="polite">
        {#if odds === null}
            Pick a winner in any game to start.
        {:else}
            {champion ? `${champion.name} wins the title. ` : ''}{made} of {games.length} games picked. The chance {made === 1 ? 'that pick is' : 'all of them are'} right is {oneIn(odds)}.
            {#if graded.length}{' '}So far {right} of {graded.length} {graded.length === 1 ? 'is' : 'are'} right.{/if}
        {/if}
    </p>
    <div class="pick-bracket" style={`--pick-rounds: ${rounds.length}`} role="group" aria-label={`${season} College Football Playoff bracket, yours to fill in`}>
        {#each rounds as round, r}
            <section>
                <h2 class="fs-6 text-md-center">{round}</h2>
                <div class="pick-games">
                    {#each games.filter((g) => g.round === r) as game (game.index)}
                        <div class="pick-game border" data-game={game.index}>
                            {#each game.sides as seed, i}
                                {@const team = seed === null ? null : bySeed.get(seed)!}
                                <button type="button" class={['pick-slot', game.pick !== null && game.pick === seed && 'pick-won', i === 1 && 'border-top']} disabled={!ready || !team || !game.chances}
                                    aria-pressed={team ? game.pick === seed : undefined} onclick={() => set(choose(teams, picks, game.index, seed!))}>
                                    {#if team}
                                        <span class="text-muted numeral pick-seed">{team.seed}</span>
                                        <img class={`team-logo-${team.id}`} width="20" height="20" loading="lazy" src={smallTeamLogo('cfb', team.id)} alt="" />
                                        <span class="pick-name text-truncate">{team.name}</span>
                                        {#if game.pick === seed && results[game.index] !== null}<span aria-hidden="true">{game.pick === results[game.index] ? '✓' : '✗'}</span><span class="visually-hidden">{game.pick === results[game.index] ? 'right' : 'wrong'}</span>{/if}
                                        <span class="numeral">{game.chances ? pct(game.chances[i]) : ''}</span>
                                    {:else}
                                        {@const from = games[game.feeds[i]!]}
                                        <span class="text-muted small text-truncate">{waitingOn(from.sides.map((s) => (s === null ? null : bySeed.get(s)!.abbr)), rounds[from.round].toLowerCase().replace(/s$/, ''))}</span>
                                    {/if}
                                </button>
                            {/each}
                        </div>
                    {/each}
                </div>
            </section>
        {/each}
    </div>
</div>

<style>
    .pick-games { display: flex; flex-direction: column; gap: 0.5rem; }
    .pick-game { border-radius: 0.25rem; overflow: hidden; }
    .pick-slot { display: flex; align-items: center; gap: 0.5rem; width: 100%; min-height: 2.75rem; padding: 0.25rem 0.5rem; border: 0; background: transparent; color: inherit; text-align: left; }
    .pick-slot:not(:disabled):hover { background: rgba(128, 128, 128, 0.12); }
    .pick-won, .pick-won:not(:disabled):hover { font-weight: 700; background: rgba(128, 128, 128, 0.25); }
    .pick-seed { width: 1.25rem; text-align: center; }
    .pick-name { flex: 1 1 auto; min-width: 0; }
    section + section { margin-top: 1rem; }
    @media (min-width: 768px) {
        .pick-bracket { display: grid; grid-template-columns: repeat(var(--pick-rounds), minmax(12rem, 1fr)); gap: 0.75rem; overflow-x: auto; padding-bottom: 0.5rem; }
        section { display: flex; flex-direction: column; }
        section + section { margin-top: 0; }
        .pick-games { flex: 1 1 auto; justify-content: space-around; }
        .pick-slot { min-height: 2.25rem; }
    }
</style>
