<script lang="ts" generics="K extends string">
    // The board around a day's games (/<nba|wnba>/play and /play): the game buttons, the saved moves and the results to copy. The server
    // renders the games unplayed; the reader's moves are kept in this browser, by set and day, and nothing is sent. Every game is its list of
    // moves (utils/playMoves.ts), so a reload plays them back.
    import { onMount, untrack, type Snippet } from 'svelte';
    import { emptyMoves, keptMoves, resultsText, withMove, type DoneOf, type GameTab, type MovesOf, type RulesOf } from '../../utils/playMoves';
    interface Props {
        id: string;
        /** which set the moves belong to, as in `gop-play-nba-2026-12-24` */
        set: string;
        day: string;
        dayLabel: string;
        /** what the copied results call the set */
        heading: string;
        url: string;
        games: readonly GameTab<K>[];
        rules: RulesOf<K>;
        done: (moves: MovesOf<K>) => DoneOf<K>;
        body: Snippet<[K, MovesOf<K>, (game: K, move: number) => void]>;
    }
    const { id, set, day, dayLabel, heading, url, games, rules, done, body }: Props = $props();
    const store = $derived(`gop-play-${set}-${day}`);
    let moves = $state<MovesOf<K>>(untrack(() => emptyMoves(rules)));
    let tab = $state<K>(untrack(() => games[0].key));
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let unsaved = $state(false);
    const results = $derived(done(moves));
    const share = $derived(resultsText(heading, dayLabel, url, games, results));

    onMount(() => {
        try {
            moves = keptMoves(rules, localStorage.getItem(store));
            // yesterday's and older boards stay for the days that still open
            for (const k of Object.keys(localStorage)) if (k.startsWith(`gop-play-${set}-`) && k.slice(-10) < new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10)) localStorage.removeItem(k);
        } catch { unsaved = true; /* storage blocked: the games still play */ }
        ready = true;
        // a move made in another tab on the same games (no key: that tab cleared everything)
        const other = (e: StorageEvent) => { if (e.key === store || e.key === null) try { moves = keptMoves(rules, localStorage.getItem(store)); } catch { unsaved = true; } };
        window.addEventListener('storage', other);
        return () => window.removeEventListener('storage', other);
    });
    function play(game: K, move: number) {
        // while nothing can be saved, the page's own moves are the ones to add to
        let saved: string | null = JSON.stringify(moves);
        if (!unsaved) try { saved = localStorage.getItem(store); } catch { unsaved = true; }
        const next = withMove(rules, saved, moves, game, move);
        moves = next.moves;
        copied = 'no';
        if (next.record !== null) try { localStorage.setItem(store, next.record); unsaved = false; } catch { unsaved = true; }
    }
    async function copy() {
        try { await navigator.clipboard.writeText(share); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div {id} data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-3" role="group" aria-label="Game">
        {#each games as g (g.key)}<button type="button" class={['btn btn-sm', tab === g.key ? 'btn-secondary' : 'btn-outline-secondary']} aria-pressed={tab === g.key} disabled={!ready} onclick={() => { tab = g.key; }}>{g.label}{#if results[g.key]}<span aria-hidden="true">{' '}✓</span><span class="visually-hidden">, finished</span>{/if}</button>{/each}
    </div>
    <!-- the games' own buttons wait for the saved moves -->
    <fieldset disabled={!ready} data-game={tab}>
        <legend class="fs-4">{games.find((g) => g.key === tab)!.label}</legend>
        {@render body(tab, moves, play)}
    </fieldset>
    {#if unsaved}<p class="small text-muted" id="play-unsaved">This browser isn't saving your moves, so reloading the page starts the games over.</p>{/if}
    {#if Object.values(results).some((d) => d !== null)}
        <div class="border-top pt-3 mt-3" id="play-share">
            <button type="button" class="btn btn-sm btn-outline-secondary" onclick={copy}>{copied === 'yes' ? 'Copied' : 'Copy my results'}</button>
            {#if copied === 'failed'}<pre class="small mt-2 mb-0 text-wrap">{share}</pre>{/if}
        </div>
    {/if}
</div>
