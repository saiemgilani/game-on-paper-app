<script lang="ts">
    // Blind résumé: five pairs of ranked teams without their names. A move is 0 for the first team, 1 for the second: the one the reader says
    // the playoff committee had higher.
    import { higherRanked, rankingLabel, type Resume, type ResumeGame } from '../../utils/cfbDailyGames';
    interface Props { game: ResumeGame; moves: number[]; play: (move: number) => void }
    const { game, moves, play }: Props = $props();
    const right = (i: number) => moves[i] === higherRanked(game.pairs[i]);
    const score = $derived(moves.filter((_, i) => right(i)).length);
    const pair = $derived(game.pairs[moves.length]);
    const last = $derived(moves.length - 1);
    const TEAMS = ['Team A', 'Team B'];
    const place = (r: number | null, none: string) => (r === null ? none : r === 0 ? 'Unranked' : `No. ${r}`);
    const LINES: [string, (r: Resume) => string][] = [
        ['Record', (r) => `${r.won}-${r.lost}`],
        ['Against ranked teams', (r) => `${r.rankedWon}-${r.rankedLost}`],
        ['Best win', (r) => place(r.best, 'None')],
        ['Worst loss', (r) => place(r.worst, 'None')],
        ['Points a game', (r) => r.scored.toFixed(1)],
        ['Points allowed a game', (r) => r.allowed.toFixed(1)],
        ["Opponents' wins", (r) => (r.opponents === null ? 'None yet' : `${Math.round(100 * r.opponents)}%`)],
    ];
</script>

<p>Two teams, no names. Which one did the playoff committee rank higher? {game.pairs.length} pairs from one ranking.</p>
<div aria-live="polite" id="resume-result">
    {#if last >= 0}{@const [a, b] = game.pairs[last]}<p class="mb-2"><strong>{right(last) ? 'Right.' : 'Wrong.'}</strong> In {game.season}, Team A was No. {a.rank} {a.name}, Team B No. {b.rank} {b.name}.</p>{/if}
    {#if !pair}<p class="fw-bold">You got {score} of {game.pairs.length}. {rankingLabel(game)}.</p>{/if}
</div>
{#if pair}
    <div class="border rounded p-3 mb-3 question" id="resume-question">
        <div class="small text-muted">Pair {moves.length + 1} of {game.pairs.length}, {score} right so far</div>
        <table class="table table-sm mb-3 mt-2">
            <thead><tr><td></td>{#each TEAMS as t (t)}<th scope="col" class="text-center">{t}</th>{/each}</tr></thead>
            <tbody>{#each LINES as [label, value] (label)}<tr><th scope="row" class="fw-normal">{label}</th>{#each pair as side, i (i)}<td class="text-center numeral">{value(side.resume)}</td>{/each}</tr>{/each}</tbody>
        </table>
        <div class="d-flex gap-2">
            {#each TEAMS as t, i (t)}<button type="button" class="btn btn-outline-secondary flex-fill py-2" onclick={() => play(i)}>{t}</button>{/each}
        </div>
    </div>
    <p class="small text-muted">Best win and worst loss are by the opponent's place in the same ranking. Opponents' wins are the share of their other games that this team's FBS opponents had won.</p>
{/if}
{#if moves.length}
    <ol class="ps-4" id="resume-answers">
        {#each moves as m, i (i)}{@const [a, b] = game.pairs[i]}<li>{right(i) ? '✓' : '✗'}<span class="visually-hidden"> {right(i) ? 'right' : 'wrong'}</span> No. {a.rank} {a.name} ({a.resume.won}-{a.resume.lost}) and No. {b.rank} {b.name} ({b.resume.won}-{b.resume.lost}), you said {(m === 0 ? a : b).name}</li>{/each}
    </ol>
{/if}

<style>.question { max-width: 28rem; }</style>
