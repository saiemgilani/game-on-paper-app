<script lang="ts">
    // Perfect five: a player from each of five teams, each for a different stat, the averages hidden until the pick. A move is player * 5 + stat.
    import { pickPoints, STAT_NAMES, STATS, type Rosters } from '../../../utils/miniGames';
    interface Props { game: Rosters; label: (season: number) => string; moves: number[]; play: (move: number) => void }
    const { game, label, moves, play }: Props = $props();
    // the player chosen, for the team they were chosen on: another tab can move the game on to the next
    let chosen = $state<{ team: number; player: number } | null>(null);
    const who = $derived(chosen?.team === moves.length ? chosen.player : null);
    const picks = $derived(moves.map((m, i) => { const p = game.teams[i].players[Math.floor(m / 5)], stat = STATS[m % 5]; return { name: p.name, stat, team: game.teams[i], value: p.stats[stat], points: pickPoints(p.stats[stat], stat, game.tops) }; }));
    const total = $derived(picks.reduce((s, p) => s + p.points, 0));
    const team = $derived(game.teams[moves.length]);
    const left = $derived(STATS.filter((s) => !picks.some((p) => p.stat === s)));
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    function pick(stat: (typeof STATS)[number]) { const move = who! * 5 + STATS.indexOf(stat); chosen = null; play(move); }
</script>

<p>Five teams, one at a time. Take one player from each, and use each stat once: points, rebounds, assists, steals and blocks. A pick earns up to 100, for the best average in that stat on any of the five teams.</p>
<p class="fw-bold mb-2" aria-live="polite" id="five-result">
    {#if !team}You scored {total}. The best possible today was {game.best}.{:else if picks.length}{picks.at(-1)!.name}: {picks.at(-1)!.value.toFixed(1)} {STAT_NAMES[picks.at(-1)!.stat]} a game, {picks.at(-1)!.points} points. Total {total}.{/if}
</p>
{#if team}
    <div class="border rounded p-3 mb-3 team" id="five-team">
        <div class="small text-muted">Team {moves.length + 1} of 5</div>
        <div class="fs-5 fw-bold mb-2">{label(team.season)} {team.name}</div>
        <div class="players" role="group" aria-label="Players">
            {#each team.players as p, i (i)}<button type="button" class={['btn', who === i ? 'btn-secondary' : 'btn-outline-secondary']} aria-pressed={who === i} onclick={() => { chosen = { team: moves.length, player: i }; }}>{p.name}</button>{/each}
        </div>
        <div class="mt-3 mb-1 small">{who === null ? 'Choose a player first, then the stat to use them for.' : `Use ${team.players[who].name} for:`}</div>
        <div class="d-flex flex-wrap gap-2" role="group" aria-label="Stat">
            {#each left as s (s)}<button type="button" class="btn btn-outline-secondary" disabled={who === null} onclick={() => pick(s)}>{cap(STAT_NAMES[s])}</button>{/each}
        </div>
    </div>
{/if}
{#if picks.length}
    <table class="table table-sm picks" id="five-picks">
        <thead><tr><th scope="col">Pick</th><th scope="col">Stat</th><th scope="col" class="text-end">Average</th><th scope="col" class="text-end">Points</th></tr></thead>
        <tbody>{#each picks as p (p.stat)}<tr><td>{p.name}<span class="d-block small text-muted">{label(p.team.season)} {p.team.name}</span></td><td>{cap(STAT_NAMES[p.stat])}</td><td class="text-end numeral">{p.value.toFixed(1)}</td><td class="text-end numeral">{p.points}</td></tr>{/each}</tbody>
    </table>
{/if}

<style>
    .team, .picks { max-width: 32rem; }
    .players { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
    .players .btn { min-height: 2.75rem; white-space: normal; }
</style>
