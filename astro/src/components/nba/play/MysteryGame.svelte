<script lang="ts">
    // Mystery player: eight guesses at one of last season's regulars, each answered with how close its team, size, draft and averages are.
    import NameSearch from './NameSearch.svelte';
    import { hints, MYSTERY_GUESSES, type Mystery } from '../../../utils/miniGames';
    interface Props { game: Mystery; season: string; moves: number[]; play: (move: number) => void }
    const { game, season, moves, play }: Props = $props();
    const answer = $derived(game.players[game.answer]);
    const won = $derived(moves.includes(game.answer));
    const over = $derived(won || moves.length >= MYSTERY_GUESSES);
    // the names still open, so a player can't be guessed twice
    const open = $derived(game.players.map((_, i) => i).filter((i) => !moves.includes(i)));
    const GO = { higher: '▲', lower: '▼' };
</script>

<p>One regular from {season}, someone who played at least 24 minutes a game. You have {MYSTERY_GUESSES} guesses. An arrow points to where the mystery player's number is.</p>
{#if !over}<NameSearch id="mystery-guess" label={`Guess ${moves.length + 1} of ${MYSTERY_GUESSES}`} names={open.map((i) => game.players[i].name)} pick={(i) => play(open[i])} />{/if}
<p class="my-2 fw-bold" aria-live="polite" id="mystery-result">{#if won}{answer.name}. You got it in {moves.length}.{:else if over}It was {answer.name}, {answer.team}.{/if}</p>
{#if moves.length}
    <ol class="list-unstyled" id="mystery-guesses">
        {#each moves.toReversed() as m (m)}
            <li class="mb-3">
                <div class="fw-bold mb-1">{game.players[m].name}</div>
                <div class="tiles">
                    {#each hints(game.players[m], answer) as h (h.label)}
                        <div class={['tile', h.match]}>
                            <span class="small">{h.label}</span>
                            <span class="numeral fw-bold">{h.value}{#if h.go}<span aria-hidden="true">{' '}{GO[h.go]}</span>{/if}</span>
                            <span class="visually-hidden">{h.match === 'yes' ? 'matches' : `${h.match === 'close' ? 'close' : 'not close'}${h.go ? `, the mystery player is ${h.go}` : ''}`}</span>
                        </div>
                    {/each}
                </div>
            </li>
        {/each}
    </ol>
    <p class="small text-muted">Solid green matches. A dashed border is close: within 2 inches, 2 draft years, 2 points, or 1 rebound or assist.</p>
{/if}

<style>
    .tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.375rem; max-width: 40rem; }
    .tile { display: flex; flex-direction: column; align-items: center; padding: 0.25rem; border: 2px solid rgba(128, 128, 128, 0.4); border-radius: 0.25rem; }
    .yes { background: #146c43; border-color: #146c43; color: #fff; }
    .close { border: 2px dashed #b98900; }
    @media (min-width: 576px) { .tiles { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
</style>
