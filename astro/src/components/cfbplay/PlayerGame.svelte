<script lang="ts">
    // Guess the player: eight guesses at someone's biggest season, each answered with how close its season, team and numbers are.
    import NameSearch from '../nba/play/NameSearch.svelte';
    import HintTiles from '../play/HintTiles.svelte';
    import { GUESS_FLOORS, GUESSES, guessHints, type GuessGame } from '../../utils/cfbDailyGames';
    interface Props { game: GuessGame; moves: number[]; play: (move: number) => void }
    const { game, moves, play }: Props = $props();
    const answer = $derived(game.players[game.answer]);
    const won = $derived(moves.includes(game.answer));
    const over = $derived(won || moves.length >= GUESSES);
    // the names still open, so a player can't be guessed twice
    const open = $derived(game.players.map((_, i) => i).filter((i) => !moves.includes(i)));
    const note = (i: number) => `${game.players[i].team} ${game.players[i].season}`;
</script>

<p>One of {game.players.length} players with {GUESS_FLOORS} in a season from {game.first} to {game.last}, each shown in their biggest one. You have {GUESSES} guesses. An arrow points to where the answer's number is.</p>
{#if !over}<NameSearch id="player-guess" label={`Guess ${moves.length + 1} of ${GUESSES}`} names={open.map((i) => game.players[i].name)} notes={open.map(note)} pick={(i) => play(open[i])} />{/if}
<p class="my-2 fw-bold" aria-live="polite" id="player-result">{#if won}{answer.name}, {note(game.answer)}. You got it in {moves.length}.{:else if over}It was {answer.name}, {note(game.answer)}.{/if}</p>
{#if moves.length}
    <ol class="list-unstyled" id="player-guesses">
        {#each moves.toReversed() as m (m)}<li class="mb-3"><div class="fw-bold mb-1">{game.players[m].name}</div><HintTiles hints={guessHints(game.players[m], answer)} answer="the answer" /></li>{/each}
    </ol>
    <p class="small text-muted">Solid green matches. A dashed border is close: within 1 season, 300 yards or 3 touchdowns. Yards and touchdowns are passing, rushing and receiving together, bowls included.</p>
{/if}
