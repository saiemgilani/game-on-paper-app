<script lang="ts">
    // Higher or lower: a chain of well-known player seasons in one stat, each against the one before it. A move is 1 for higher, 0 for lower.
    import { isHigher, QUESTIONS, yardsName, type HigherGame } from '../../utils/cfbDailyGames';
    interface Props { game: HigherGame; moves: number[]; play: (move: number) => void }
    const { game, moves, play }: Props = $props();
    const yards = (n: number) => n.toLocaleString('en-US');
    const right = (i: number) => isHigher(game, i) === (moves[i] === 1);
    const score = $derived(moves.filter((_, i) => right(i)).length);
    const over = $derived(moves.length >= QUESTIONS);
    const before = $derived(game.chain[moves.length]);
    const next = $derived(game.chain[moves.length + 1]);
    const last = $derived(moves.length - 1);
</script>

<p>Did the next player's season have more or fewer {yardsName(game.stat)} than the one before it? {QUESTIONS} questions, one try each.</p>
<div aria-live="polite" id="higher-result">
    {#if last >= 0}<p class="mb-2"><strong>{right(last) ? 'Right.' : 'Wrong.'}</strong> {before.name} had <span class="numeral">{yards(before.value)}</span> in {before.season}.</p>{/if}
    {#if over}<p class="fw-bold">You got {score} of {QUESTIONS}.</p>{/if}
</div>
{#if !over}
    <div class="border rounded p-3 mb-3 question" id="higher-question">
        <div class="small text-muted">Question {moves.length + 1} of {QUESTIONS}, {score} right so far</div>
        <div class="mt-2">{before.name}, {before.team} {before.season}</div>
        <div><span class="numeral fs-4 fw-bold">{yards(before.value)}</span> {yardsName(game.stat)} in {before.games} games</div>
        <div class="fs-5 fw-bold mt-3">{next.name}</div>
        <div class="mb-3">{next.team} {next.season}, {next.games} games</div>
        <div class="d-flex gap-2">
            <button type="button" class="btn btn-outline-secondary flex-fill py-2" onclick={() => play(1)}>Higher</button>
            <button type="button" class="btn btn-outline-secondary flex-fill py-2" onclick={() => play(0)}>Lower</button>
        </div>
    </div>
{/if}
{#if moves.length}
    <ol class="ps-4" id="higher-answers">
        {#each moves as m, i (i)}{@const s = game.chain[i + 1]}<li>{right(i) ? '✓' : '✗'}<span class="visually-hidden"> {right(i) ? 'right' : 'wrong'}</span> {s.name}, {s.team} {s.season}: <span class="numeral">{yards(s.value)}</span>, you said {m === 1 ? 'higher' : 'lower'} than <span class="numeral">{yards(game.chain[i].value)}</span></li>{/each}
    </ol>
{/if}

<style>.question { max-width: 24rem; }</style>
