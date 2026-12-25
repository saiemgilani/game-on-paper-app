<script lang="ts">
    // College football's daily games' island (/play, 'cfb-daily-games'): the four games on the board play/PlayBoard.svelte.
    import PlayBoard from '../play/PlayBoard.svelte';
    import FourGame from './FourGame.svelte';
    import HigherGame from './HigherGame.svelte';
    import PlayerGame from './PlayerGame.svelte';
    import ResumeGame from './ResumeGame.svelte';
    import { DAILY_GAMES, dailyResults, dailyRules, type DailyGames } from '../../utils/cfbDailyGames';
    interface Props { day: string; dayLabel: string; url: string; games: DailyGames }
    const { day, dayLabel, url, games }: Props = $props();
</script>

<PlayBoard id="daily-games" set="cfb" {day} {dayLabel} heading="college football games" {url} games={DAILY_GAMES} rules={dailyRules(games)} done={(moves) => dailyResults(games, moves)}>
    {#snippet body(tab, moves, play)}
        {#if tab === 'resume' && games.resume}<ResumeGame game={games.resume} moves={moves.resume} play={(m) => play('resume', m)} />
        {:else if tab === 'higher' && games.higher}<HigherGame game={games.higher} moves={moves.higher} play={(m) => play('higher', m)} />
        {:else if tab === 'player' && games.player}<PlayerGame game={games.player} moves={moves.player} play={(m) => play('player', m)} />
        {:else if tab === 'four' && games.four}<FourGame game={games.four} moves={moves.four} play={(m) => play('four', m)} />
        {:else}<p class="text-muted">This game isn't ready today.</p>{/if}
    {/snippet}
</PlayBoard>
