<script lang="ts">
    // The reader's own draft board on /<mbb|wbb>/draft?view=board ('bball-draft-board'): a past class to put in a new order, or an empty board
    // for the next draft to fill from a search. Drag a row by its handle, use the arrow keys on it, or type a rank. Kept in this browser only.
    import { onMount, tick } from 'svelte';
    import NameSearch from './play/NameSearch.svelte';
    import { BOARD_SIZE, boardStore, boardText, moveTo, readBoard, typedPlayer, unpackPlayers, writeBoard, type BoardPlayer, type DraftLeague } from '../../utils/draftBoard';
    import { generateMarginalString } from '../../utils/statDisplay';
    interface Props { league: DraftLeague; year: number; upcoming: boolean; title: string; url: string; packed: string }
    const { league, year, upcoming, title, url, packed }: Props = $props();
    const players = $derived(unpackPlayers(packed));
    const store = $derived(boardStore(league, year, upcoming));
    // svelte-ignore state_referenced_locally
    let board = $state.raw<BoardPlayer[]>(readBoard(null, players, upcoming));
    let before = $state.raw<BoardPlayer[] | null>(null);
    let ready = $state(false);
    let unsaved = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let said = $state('');
    let already = $state('');
    let drag = $state<{ from: number; to: number } | null>(null);
    let body = $state<HTMLTableSectionElement | null>(null);
    const on = $derived(new Set(board.map((p) => p.key)));
    const full = $derived(upcoming && board.length >= BOARD_SIZE);
    const open = $derived(upcoming ? players.filter((p) => !on.has(p.key)) : []);
    const moved = $derived(upcoming ? board.length > 0 : board.some((p, i) => p.key !== players[i].key));
    const text = $derived(boardText(title, board, url));

    // once a draft is held, the board made before it is the order its class starts in
    const next = $derived(boardStore(league, year, true));
    const saved = () => localStorage.getItem(store) ?? (upcoming ? null : localStorage.getItem(next));
    const read = () => { try { board = readBoard(saved(), players, upcoming); } catch { unsaved = true; /* storage blocked: the board still works */ } };
    onMount(() => {
        read();
        ready = true;
        // the board shown here changed in another tab (no key: that tab cleared everything)
        const shown = (key: string) => key === store || (key === next && localStorage.getItem(store) === null);
        const elsewhere = (e: StorageEvent) => { if (e.key === null || shown(e.key)) { stop(); before = null; read(); } };
        window.addEventListener('storage', elsewhere);
        return () => { stop(); window.removeEventListener('storage', elsewhere); };
    });
    function keep(list: BoardPlayer[], undo: BoardPlayer[] | null = null) {
        stop(); // a drag under way holds places in the old order
        board = list;
        before = undo;
        copied = 'no';
        already = '';
        try { localStorage.setItem(store, writeBoard(list)); unsaved = false; } catch { unsaved = true; }
    }
    async function move(from: number, to: number, refocus = '') {
        const at = Math.max(0, Math.min(board.length - 1, to));
        if (from === at) return;
        const { name, key } = board[from];
        keep(moveTo(board, from, at));
        said = `${name} is now number ${at + 1}`;
        if (!refocus) return;
        await tick(); // a moved row loses the focus
        body?.querySelector<HTMLElement>(`tr[data-key="${CSS.escape(key)}"] ${refocus}`)?.focus();
    }
    function rank(e: Event, from: number) {
        const input = e.currentTarget as HTMLInputElement, to = Math.round(Number(input.value));
        if (input.value.trim() && Number.isFinite(to)) void move(from, to - 1, 'input');
        input.value = String(board.findIndex((p) => p.key === input.dataset.for) + 1);
    }
    function add(p: BoardPlayer) {
        if (full || on.has(p.key)) return;
        keep([...board, p]);
        said = `${p.name} added at number ${board.length}`;
    }
    function addTyped(typed: string) {
        const p = typedPlayer(typed, [...board, ...open]);
        if (on.has(p.key)) already = `${p.name} is already on your board.`;
        else add(p);
    }
    function remove(i: number) { said = `${board[i].name} removed`; keep(board.filter((_, j) => j !== i), board); }
    function reset() { said = upcoming ? 'Board cleared' : 'Back to the draft order'; keep(readBoard(null, players, upcoming), board); }
    function undo() { if (before) { said = 'Undone'; keep(before); } }
    async function copy() { try { await navigator.clipboard.writeText(text); copied = 'yes'; } catch { copied = 'failed'; } }

    // dragging: the row stays put, dimmed, and a line shows where it would land
    let y = 0, frame = 0;
    function aim() {
        if (!drag || !body) return;
        const rows = [...body.rows];
        let to = rows.findIndex((r) => { const box = r.getBoundingClientRect(); return y < box.top + box.height / 2; });
        if (to < 0) to = rows.length;
        drag = { from: drag.from, to: to > drag.from ? to - 1 : to };
    }
    function scroll() {
        const edge = 72, by = y < edge ? y - edge : y > window.innerHeight - edge ? y - window.innerHeight + edge : 0;
        if (by) { window.scrollBy({ top: by / 4, behavior: 'instant' }); aim(); }
        frame = requestAnimationFrame(scroll);
    }
    function grab(e: PointerEvent, from: number) {
        if (e.button !== 0 || drag) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        y = e.clientY;
        drag = { from, to: from };
        frame = requestAnimationFrame(scroll);
    }
    function stop() { cancelAnimationFrame(frame); drag = null; }
    function drop() { const d = drag; stop(); if (d) void move(d.from, d.to); }
    function keys(e: KeyboardEvent, i: number) {
        if (e.key === 'Escape' && drag) { stop(); return; }
        const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (by) { e.preventDefault(); if (!drag) void move(i, i + by, '.handle'); }
    }
    const landing = (i: number) => (!drag || drag.to === drag.from || drag.to !== i ? '' : drag.to < drag.from ? 'above' : 'below');
</script>

<div id="draft-board" data-ready={ready ? 'true' : undefined}>
    {#if upcoming}
        <div class="mb-3">
            <NameSearch id="draft-add" label="Add a player" names={open.map((p) => p.name)} notes={open.map((p) => p.team)} disabled={!ready || full} pick={(i) => add(open[i])} other={addTyped} />
            <p class="small text-muted mt-1 mb-0" id="draft-already" aria-live="polite">{already}</p>
            {#if full}<p class="small text-muted mt-1 mb-0">A board holds {BOARD_SIZE} players. Remove one to add another.</p>{/if}
        </div>
    {/if}
    {#if board.length}
        <table class="table table-sm align-middle mb-3" class:dragging={drag !== null}>
            <thead><tr>
                <th scope="col" class="tight"><span class="visually-hidden">Move</span></th><th scope="col" class="tight">Rank</th><th scope="col">Player</th>
                <th scope="col" class="text-center"><abbr title="Box plus-minus">BPM</abbr></th>
                {#if upcoming}<th scope="col"><span class="visually-hidden">Remove</span></th>{:else}<th scope="col" class="text-center">Pick</th><th scope="col" class="text-center text-nowrap"><abbr title="Places higher or lower than the pick">+/−</abbr></th>{/if}
            </tr></thead>
            <tbody bind:this={body}>
                {#each board as p, i (p.key)}
                    <tr data-key={p.key} class={[drag?.from === i && 'held', landing(i)]}>
                        <td class="p-0"><button type="button" class="handle" disabled={!ready} aria-label={`Move ${p.name}: drag, or use the up and down arrow keys`} onpointerdown={(e) => grab(e, i)} onpointermove={(e) => { if (drag) { y = e.clientY; aim(); } }} onpointerup={drop} onpointercancel={stop} onkeydown={(e) => keys(e, i)}><span aria-hidden="true">⠿</span></button></td>
                        <td><input class="form-control form-control-sm numeral rank" type="number" inputmode="numeric" min="1" max={board.length} value={i + 1} data-for={p.key} disabled={!ready} aria-label={`Rank of ${p.name}`} onchange={(e) => rank(e, i)} /></td>
                        <th scope="row" class="fw-normal">{p.name}{#if p.team}{' '}<span class="text-small text-muted">{p.team}</span>{/if}</th>
                        <td class="text-center numeral">{p.bpm === null ? '—' : generateMarginalString(p.bpm, 1, 1)}</td>
                        {#if upcoming}<td class="text-end p-0"><button type="button" class="btn-close p-3" disabled={!ready} aria-label={`Remove ${p.name}`} onclick={() => remove(i)}></button></td>
                        {:else}<td class="text-center numeral">{p.pick}</td><td class="text-center numeral">{p.pick === i + 1 ? '0' : generateMarginalString(p.pick! - i - 1, 1, 0)}</td>{/if}
                    </tr>
                {/each}
            </tbody>
        </table>
    {:else if ready}<p class="text-muted" id="draft-board-empty">Your board is empty. Type a name to add your first player.</p>{/if}
    <div class="d-flex flex-wrap gap-2">
        {#if board.length}<button type="button" class="btn btn-sm btn-outline-secondary" id="draft-copy" disabled={!ready} onclick={copy}>{copied === 'yes' ? 'Copied' : 'Copy my board'}</button>{/if}
        {#if moved}<button type="button" class="btn btn-sm btn-outline-secondary" id="draft-reset" disabled={!ready} onclick={reset}>{upcoming ? 'Clear my board' : 'Back to the draft order'}</button>{/if}
        {#if before}<button type="button" class="btn btn-sm btn-outline-secondary" id="draft-undo" onclick={undo}>Undo</button>{/if}
    </div>
    {#if copied === 'failed'}<pre class="small mt-2 mb-0 text-wrap">{text}</pre>{/if}
    {#if unsaved}<p class="small text-muted mt-2 mb-0" id="draft-unsaved">This browser isn't saving your board, so reloading the page starts it over.</p>{/if}
    <p class="visually-hidden" aria-live="polite">{said}</p>
</div>

<style>
    #draft-board table { max-width: 44rem; }
    .tight { width: 1%; }
    .handle { width: 2.75rem; height: 2.75rem; border: 0; background: transparent; color: inherit; cursor: grab; touch-action: none; }
    .dragging, .dragging .handle { cursor: grabbing; user-select: none; }
    .rank { width: 3.5rem; }
    .held { opacity: 0.4; }
    .above > :global(*) { box-shadow: inset 0 3px 0 currentColor; }
    .below > :global(*) { box-shadow: inset 0 -3px 0 currentColor; }
</style>
