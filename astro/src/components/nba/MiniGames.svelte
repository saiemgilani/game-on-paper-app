<script lang="ts">
    // The daily mini games' island (/<nba|wnba>/play, 'bball-mini-games'): the four games on the board play/PlayBoard.svelte.
    import PlayBoard from '../play/PlayBoard.svelte';
    import FiveGame from './play/FiveGame.svelte';
    import GridGame from './play/GridGame.svelte';
    import MysteryGame from './play/MysteryGame.svelte';
    import OverUnderGame from './play/OverUnderGame.svelte';
    import { seasonLabel } from '../../nba/seasons';
    import { GAMES, movesAllowed, summaries, type MiniGames, type PlayLeague } from '../../utils/miniGames';
    interface Props { league: PlayLeague; day: string; dayLabel: string; url: string; games: MiniGames }
    const { league, day, dayLabel, url, games }: Props = $props();
    const label = (season: number) => (league === 'nba' ? seasonLabel(season) : String(season));
</script>

<PlayBoard id="mini-games" set={league} {day} {dayLabel} heading={`${league.toUpperCase()} mini games`} {url} games={GAMES} rules={movesAllowed(games)} done={(moves) => summaries(games, moves)}>
    {#snippet body(tab, moves, play)}
        {#if tab === 'mystery' && games.mystery}<MysteryGame game={games.mystery} season={label(games.mystery.season)} moves={moves.mystery} play={(m) => play('mystery', m)} />
        {:else if tab === 'overUnder' && games.overUnder.length}<OverUnderGame game={games.overUnder} {label} moves={moves.overUnder} play={(m) => play('overUnder', m)} />
        {:else if tab === 'grid' && games.grid}<GridGame {league} game={games.grid} {label} moves={moves.grid} play={(m) => play('grid', m)} />
        {:else if tab === 'five' && games.five}<FiveGame game={games.five} {label} moves={moves.five} play={(m) => play('five', m)} />
        {:else}<p class="text-muted">This game isn't ready today.</p>{/if}
    {/snippet}
</PlayBoard>
