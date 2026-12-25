<script lang="ts">
    // The kneel-out calculator's island (/kneel, 'football-kneel-out'). Rendered on the server with the starting numbers, then the reader's own,
    // which live in the address (?kneel=). utils/kneelOut.ts holds the rules.
    import { onMount } from 'svelte';
    import { KNEEL_START, clock, decodeKneel, encodeKneel, kneelPlan, type KneelState, type KneelStep } from '../../utils/kneelOut';

    let game = $state<KneelState>({ ...KNEEL_START });
    let ready = $state(false);
    const plan = $derived(kneelPlan(game));
    const minutes = $derived(Math.floor(game.seconds / 60));
    const ORDINALS = ['1st', '2nd', '3rd', '4th'];
    const AFTER: Record<KneelStep['after'], string> = { runs: 'Clock runs', timeout: 'Defense timeout', 'two-minute': 'Two-minute stop', over: '' };
    onMount(() => { game = decodeKneel(new URLSearchParams(window.location.search).get('kneel')); ready = true; });
    function set(over: Partial<KneelState>) {
        const next = { ...game, ...over };
        game = { ...next, seconds: Math.max(1, Math.min(300, next.seconds)) };
        const url = new URL(window.location.href);
        url.searchParams.set('kneel', encodeKneel(game));
        window.history.replaceState(window.history.state, '', url);
    }
</script>

<div id="kneel-out" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-3 align-items-end mb-3">
        <label class="form-label mb-0">Minutes
            <select class="form-select form-select-sm" id="kneel-minutes" disabled={!ready} value={minutes} onchange={(e) => set({ seconds: Number(e.currentTarget.value) * 60 + (game.seconds % 60) })}>
                {#each [0, 1, 2, 3, 4, 5] as m}<option value={m}>{m}</option>{/each}
            </select></label>
        <label class="form-label mb-0">Seconds
            <select class="form-select form-select-sm" id="kneel-seconds" disabled={!ready} value={game.seconds % 60} onchange={(e) => set({ seconds: minutes * 60 + Number(e.currentTarget.value) })}>
                {#each Array.from({ length: 60 }, (_, i) => i) as s}<option value={s}>{String(s).padStart(2, '0')}</option>{/each}
            </select></label>
        <label class="form-label mb-0">Down
            <select class="form-select form-select-sm" id="kneel-down" disabled={!ready} value={game.down} onchange={(e) => set({ down: Number(e.currentTarget.value) })}>
                {#each ORDINALS as d, i}<option value={i + 1}>{d}</option>{/each}
            </select></label>
        <label class="form-label mb-0">Defense timeouts
            <select class="form-select form-select-sm" id="kneel-timeouts" disabled={!ready} value={game.timeouts} onchange={(e) => set({ timeouts: Number(e.currentTarget.value) })}>
                {#each [0, 1, 2, 3] as t}<option value={t}>{t}</option>{/each}
            </select></label>
        <div class="form-check mb-1"><input class="form-check-input" type="checkbox" id="kneel-running" disabled={!ready} checked={game.running} onchange={(e) => set({ running: e.currentTarget.checked })} /><label class="form-check-label" for="kneel-running">The clock is running now</label></div>
    </div>
    <p class="fs-5 mb-2" id="kneel-answer" aria-live="polite">
        {#if plan.left === 0}<strong>Yes.</strong> The offense can kneel out the last {clock(game.seconds)}.
        {:else}<strong>No.</strong> Kneeling leaves {clock(plan.left)}, so the offense needs a first down.{/if}
    </p>
    {#if plan.steps.length}
        <table class="table table-sm align-middle w-auto" id="kneel-steps">
            <thead><tr><th scope="col" class="text-left">Down</th><th scope="col" class="text-center">Snap</th><th scope="col" class="text-center">Down at</th><th scope="col" class="text-left">Then</th></tr></thead>
            <tbody>{#each plan.steps as s (s.down)}<tr><td class="text-left">{ORDINALS[s.down - 1]}</td><td class="text-center numeral">{clock(s.snap)}</td><td class="text-center numeral">{clock(s.whistle)}</td><td class="text-left">{s.after === 'over' ? (s.whistle === 0 ? 'Game over' : 'Ball goes over') : AFTER[s.after]}</td></tr>{/each}</tbody>
        </table>
    {:else}<p class="text-muted" id="kneel-none">The clock runs out before another snap.</p>{/if}
</div>
