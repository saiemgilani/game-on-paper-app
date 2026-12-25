<script lang="ts">
    // The daily mini games' island (/<nba|wnba>/play, 'bball-mini-games'). The server renders the games unplayed; the reader's moves are kept in
    // this browser, by league and day, and nothing is sent. Every game is its list of moves, so a reload plays them back.
    import { onMount } from 'svelte';
    import FiveGame from './play/FiveGame.svelte';
    import GridGame from './play/GridGame.svelte';
    import MysteryGame from './play/MysteryGame.svelte';
    import OverUnderGame from './play/OverUnderGame.svelte';
    import { seasonLabel } from '../../nba/seasons';
    import { addMove, GAMES, noMoves, readMoves, shareText, summaries, type GameKey, type MiniGames, type Moves, type PlayLeague } from '../../utils/miniGames';
    interface Props { league: PlayLeague; day: string; dayLabel: string; url: string; games: MiniGames }
    const { league, day, dayLabel, url, games }: Props = $props();
    const store = $derived(`gop-play-${league}-${day}`);
    let moves = $state<Moves>(noMoves());
    let tab = $state<GameKey>('mystery');
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let unsaved = $state(false);
    const label = (season: number) => (league === 'nba' ? seasonLabel(season) : String(season));
    const done = $derived(summaries(games, moves));
    const share = $derived(shareText(league.toUpperCase(), dayLabel, url, done));

    onMount(() => {
        try {
            moves = readMoves(games, localStorage.getItem(store));
            // yesterday's and older boards stay for the days that still open
            for (const k of Object.keys(localStorage)) if (k.startsWith(`gop-play-${league}-`) && k.slice(-10) < new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10)) localStorage.removeItem(k);
        } catch { unsaved = true; /* storage blocked: the games still play */ }
        ready = true;
        // a move made in another tab on the same games (no key: that tab cleared everything)
        const other = (e: StorageEvent) => { if (e.key === store || e.key === null) try { moves = readMoves(games, localStorage.getItem(store)); } catch { unsaved = true; } };
        window.addEventListener('storage', other);
        return () => window.removeEventListener('storage', other);
    });
    function play(game: GameKey, move: number) {
        // while nothing can be saved, the page's own moves are the ones to add to
        let saved: string | null = JSON.stringify(moves);
        if (!unsaved) try { saved = localStorage.getItem(store); } catch { unsaved = true; }
        const next = addMove(games, saved, moves, game, move);
        moves = next.moves;
        copied = 'no';
        if (next.record !== null) try { localStorage.setItem(store, next.record); unsaved = false; } catch { unsaved = true; }
    }
    async function copy() {
        try { await navigator.clipboard.writeText(share); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div id="mini-games" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-3" role="group" aria-label="Game">
        {#each GAMES as g (g.key)}<button type="button" class={['btn btn-sm', tab === g.key ? 'btn-secondary' : 'btn-outline-secondary']} aria-pressed={tab === g.key} disabled={!ready} onclick={() => { tab = g.key; }}>{g.label}{#if done[g.key]}<span aria-hidden="true">{' '}✓</span><span class="visually-hidden">, finished</span>{/if}</button>{/each}
    </div>
    <!-- the games' own buttons wait for the saved moves -->
    <fieldset disabled={!ready} data-game={tab}>
        <legend class="fs-4">{GAMES.find((g) => g.key === tab)!.label}</legend>
        {#if tab === 'mystery' && games.mystery}<MysteryGame game={games.mystery} season={label(games.mystery.season)} moves={moves.mystery} play={(m) => play('mystery', m)} />
        {:else if tab === 'overUnder' && games.overUnder.length}<OverUnderGame game={games.overUnder} {label} moves={moves.overUnder} play={(m) => play('overUnder', m)} />
        {:else if tab === 'grid' && games.grid}<GridGame {league} game={games.grid} {label} moves={moves.grid} play={(m) => play('grid', m)} />
        {:else if tab === 'five' && games.five}<FiveGame game={games.five} {label} moves={moves.five} play={(m) => play('five', m)} />
        {:else}<p class="text-muted">This game isn't ready today.</p>{/if}
    </fieldset>
    {#if unsaved}<p class="small text-muted" id="play-unsaved">This browser isn't saving your moves, so reloading the page starts the games over.</p>{/if}
    {#if Object.values(done).some((d) => d !== null)}
        <div class="border-top pt-3 mt-3" id="play-share">
            <button type="button" class="btn btn-sm btn-outline-secondary" onclick={copy}>{copied === 'yes' ? 'Copied' : 'Copy my results'}</button>
            {#if copied === 'failed'}<pre class="small mt-2 mb-0 text-wrap">{share}</pre>{/if}
        </div>
    {/if}
</div>
