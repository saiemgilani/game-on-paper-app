<script lang="ts">
    // Pick the top four: twelve ranked teams with their records, and the four the committee had on top. A move is a team; each pick is final
    // and answered at once.
    import { PICKS, rankingLabel, type FourGame } from '../../utils/cfbDailyGames';
    import { teamLogoUrl } from '../../utils/league';
    interface Props { game: FourGame; moves: number[]; play: (move: number) => void }
    const { game, moves, play }: Props = $props();
    const over = $derived(moves.length >= PICKS);
    const right = (i: number) => game.teams[i].rank <= PICKS;
    const score = $derived(moves.filter(right).length);
    const last = $derived(moves.at(-1));
</script>

<p>{rankingLabel(game)} had these twelve teams on top. Which four were No. 1 to No. 4? Each pick is final.</p>
<div aria-live="polite" id="four-result">
    {#if last !== undefined}<p class="mb-2"><strong>{right(last) ? 'Right.' : 'Wrong.'}</strong> {game.teams[last].name} was No. {game.teams[last].rank}.</p>{/if}
    {#if over}<p class="fw-bold">You got {score} of {PICKS}.</p>{:else}<p class="small text-muted mb-2">Pick {moves.length + 1} of {PICKS}, {score} right so far</p>{/if}
</div>
<ul class="list-unstyled teams" id="four-teams">
    {#each game.teams as t, i (t.id)}
        {@const shown = over || moves.includes(i)}
        <li>
            <button type="button" class={['team', shown && right(i) && 'yes', moves.includes(i) && !right(i) && 'no']} disabled={shown} onclick={() => play(i)}>
                <img class={`team-logo-${t.id}`} width="32" height="32" src={teamLogoUrl('cfb', t.id, false)} alt="" />
                <span class="flex-fill"><span class="fw-bold d-block">{t.name}</span><span class="small d-block"><span class="numeral">{t.won}-{t.lost}</span>, <span class="numeral">{t.rankedWon}-{t.rankedLost}</span> against ranked teams</span><span class="small d-block">{t.conference}</span></span>
                {#if shown}<span class="numeral fw-bold text-nowrap">No. {t.rank}{#if moves.includes(i)}<span aria-hidden="true">{' '}{right(i) ? '✓' : '✗'}</span><span class="visually-hidden">, your pick, {right(i) ? 'right' : 'wrong'}</span>{/if}</span>{/if}
            </button>
        </li>
    {/each}
</ul>

<style>
    .teams { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.5rem; max-width: 60rem; }
    .team { display: flex; align-items: center; gap: 0.75rem; width: 100%; height: 100%; min-height: 3rem; padding: 0.5rem 0.75rem; border: 2px solid rgba(128, 128, 128, 0.4); border-radius: 0.25rem; background: transparent; color: inherit; text-align: left; }
    .team:not(:disabled):hover, .team:focus-visible { background: rgba(128, 128, 128, 0.18); }
    .yes { border-color: #146c43; }
    .no { border: 2px dashed #b98900; }
    @media (min-width: 576px) { .teams { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (min-width: 992px) { .teams { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
</style>
