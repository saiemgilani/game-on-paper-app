<script lang="ts">
    // Over or under: ten well-known seasons, each average against a line. A move is 1 for over, 0 for under.
    import { STAT_NAMES, type OverUnder } from '../../../utils/miniGames';
    interface Props { game: OverUnder[]; label: (season: number) => string; moves: number[]; play: (move: number) => void }
    const { game, label, moves, play }: Props = $props();
    const right = (i: number) => (game[i].value > game[i].line) === (moves[i] === 1);
    const score = $derived(moves.filter((_, i) => right(i)).length);
    const q = $derived(game[moves.length]);
    const last = $derived(moves.length - 1);
</script>

<p>Did they average more or less than the line that season? {game.length} questions, one try each.</p>
<div aria-live="polite" id="ou-result">
    {#if last >= 0}<p class="mb-2"><strong>{right(last) ? 'Right.' : 'Wrong.'}</strong> {game[last].name} averaged <span class="numeral">{game[last].value.toFixed(1)}</span> {STAT_NAMES[game[last].stat]} in {label(game[last].season)}.</p>{/if}
    {#if !q}<p class="fw-bold">You got {score} of {game.length}.</p>{/if}
</div>
{#if q}
    <div class="border rounded p-3 mb-3 question" id="ou-question">
        <div class="small text-muted">Question {moves.length + 1} of {game.length}, {score} right so far</div>
        <div class="fs-5 fw-bold">{q.name}</div>
        <div>{label(q.season)}, {q.team}</div>
        <div class="my-2"><span class="numeral fs-4 fw-bold">{q.line.toFixed(1)}</span> {STAT_NAMES[q.stat]} a game</div>
        <div class="d-flex gap-2">
            <button type="button" class="btn btn-outline-secondary flex-fill py-2" onclick={() => play(1)}>Over</button>
            <button type="button" class="btn btn-outline-secondary flex-fill py-2" onclick={() => play(0)}>Under</button>
        </div>
    </div>
{/if}
{#if moves.length}
    <ol class="ps-4" id="ou-answers">
        {#each moves as m, i (i)}<li>{right(i) ? '✓' : '✗'}<span class="visually-hidden"> {right(i) ? 'right' : 'wrong'}</span> {game[i].name}, {label(game[i].season)}: <span class="numeral">{game[i].value.toFixed(1)}</span> {STAT_NAMES[game[i].stat]}, you said {m === 1 ? 'over' : 'under'} <span class="numeral">{game[i].line.toFixed(1)}</span></li>{/each}
    </ol>
{/if}

<style>.question { max-width: 24rem; }</style>
