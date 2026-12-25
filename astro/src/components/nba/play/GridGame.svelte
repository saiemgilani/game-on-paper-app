<script lang="ts">
    // Fill the grid: a player for each team and mark, nine guesses, nobody twice. A move is cell * names.length + the player's index.
    import NameSearch from './NameSearch.svelte';
    import { GRID_GUESSES, markLabel, type Grid } from '../../../utils/miniGames';
    import { teamLogoUrl, type League } from '../../../utils/league';
    interface Props { league: League; game: Grid; label: (season: number) => string; moves: number[]; play: (move: number) => void }
    const { league, game, label, moves, play }: Props = $props();
    let chosen = $state<number | null>(null);
    const guesses = $derived(moves.map((m) => ({ cell: Math.floor(m / game.names.length), who: m % game.names.length })));
    const fit = (c: number, who: number) => game.cells[c].find(([w]) => w === who);
    const filled = $derived(new Map(guesses.filter((g) => fit(g.cell, g.who)).map((g) => [g.cell, g.who])));
    // a square filled from another tab is no longer chosen
    const cell = $derived(chosen !== null && !filled.has(chosen) ? chosen : null);
    const over = $derived(moves.length >= GRID_GUESSES);
    const used = $derived(new Set(filled.values()));
    const open = $derived(game.names.map((_, i) => i).filter((i) => !used.has(i) && !guesses.some((g) => g.cell === cell && g.who === i)));
    const last = $derived(guesses.at(-1));
    const where = (c: number) => `${game.teams[Math.floor(c / 3)].name}, ${markLabel(game.marks[c % 3])}`;
    function guess(i: number) { const move = cell! * game.names.length + open[i]; chosen = null; play(move); }
</script>

<p>Name a player who averaged the mark in a season they finished with the team, from {label(game.first)} to {label(game.last)} (at least {game.games} games). You have {GRID_GUESSES} guesses for nine squares, and each player counts once. A team keeps its seasons in earlier cities and under earlier names.</p>
<p class="fw-bold mb-2" aria-live="polite" id="grid-result">
    {#if over}You filled {filled.size} of 9.{:else if last}{fit(last.cell, last.who) ? 'Right' : 'Not a match'}: {game.names[last.who]}. {GRID_GUESSES - moves.length} {GRID_GUESSES - moves.length === 1 ? 'guess' : 'guesses'} left.{/if}
</p>
<div class="table-responsive">
    <table class="grid" id="grid-table">
        <thead><tr><th scope="col"><span class="visually-hidden">Team</span></th>{#each game.marks as m (m.stat)}<th scope="col" class="small">{markLabel(m)}</th>{/each}</tr></thead>
        <tbody>
            {#each game.teams as t, r (t.key)}
                <tr>
                    <th scope="row"><img class={`team-logo-${t.key}`} width="36" height="36" src={teamLogoUrl(league, t.key, false)} alt="" /><span class="d-block small">{t.abbr}</span></th>
                    {#each game.marks as m, k (m.stat)}
                        {@const c = r * 3 + k}
                        {@const who = filled.get(c)}
                        <td>
                            {#if who !== undefined}
                                <div class="square won"><span class="small fw-bold">{game.names[who]}</span><span class="small">{label(fit(c, who)![1])}</span></div>
                            {:else if over}
                                <div class="square"><span class="small text-muted">{game.cells[c].length} fit, such as {game.names[game.cells[c].at(-1)![0]]}</span></div>
                            {:else}
                                <button type="button" class={['square', cell === c && 'chosen']} aria-pressed={cell === c} aria-label={where(c)} onclick={() => { chosen = cell === c ? null : c; }}><span aria-hidden="true">+</span></button>
                            {/if}
                        </td>
                    {/each}
                </tr>
            {/each}
        </tbody>
    </table>
</div>
{#if !over}
    <div class="mt-3">
        {#if cell === null}<p class="text-muted">Press a square to guess a player for it.</p>
        {:else}{#key cell}<NameSearch id="grid-guess" label={where(cell)} names={open.map((i) => game.names[i])} pick={guess} />{/key}{/if}
    </div>
{/if}

<style>
    .grid { width: 100%; max-width: 40rem; table-layout: fixed; border-collapse: separate; border-spacing: 0.25rem; text-align: center; }
    .grid th { font-weight: 600; vertical-align: middle; }
    .grid thead th:first-child { width: 3.5rem; }
    .square { display: flex; flex-direction: column; align-items: center; justify-content: center; width: 100%; min-height: 5rem; padding: 0.25rem; border: 1px solid rgba(128, 128, 128, 0.5); border-radius: 0.25rem; background: transparent; color: inherit; overflow-wrap: anywhere; line-height: 1.2; }
    button.square { font-size: 1.5rem; }
    button.square:hover { background: rgba(128, 128, 128, 0.12); }
    .chosen { border: 2px solid currentColor; background: rgba(128, 128, 128, 0.18); }
    .won { background: #146c43; border-color: #146c43; color: #fff; }
</style>
