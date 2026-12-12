<!-- src/components/nba/ScatterBuilder.svelte -->
<script lang="ts">
    // 'bball-scatter-extras' (ACC-2026-0360): football's chart-builder extras around the basketball scatter. It adds a
    // generated title, the median crosshair's corner labels and a one-line summary, and keeps ?x=&y= in the URL so a
    // view can be shared (Copy link). The explorer itself is unchanged; with the flag off the route renders it alone.
    import { onMount, type ComponentProps } from 'svelte';
    import ScatterExplorer from './ScatterExplorer.svelte';
    import { axesFromQuery, scatterExtras } from '../../nba/scatterExtras';
    import { SCATTER_DEFAULT, SCATTER_METRICS, type AxisMetric } from '../../nba/scatterMetrics';

    let props: ComponentProps<typeof ScatterExplorer> = $props();
    const metrics = $derived(props.metrics ?? SCATTER_METRICS);
    // svelte-ignore state_referenced_locally -- the server's defaults are the first view; the URL and the pickers own the axes after that
    let x = $state<AxisMetric>((props.initial ?? SCATTER_DEFAULT).x);
    // svelte-ignore state_referenced_locally
    let y = $state<AxisMetric>((props.initial ?? SCATTER_DEFAULT).y);
    // the axes last in the URL (or opened with): nothing is written until a pick changes them
    let written = '';
    let copied = $state(false);

    onMount(() => {
        // a shared link's axes (any other value keeps the defaults)
        const asked = axesFromQuery(window.location.search, metrics);
        if (asked.x) x = asked.x;
        if (asked.y) y = asked.y;
        written = `${x}|${y}`;
    });
    // the axes ride in the URL (replaceState: no history entry per pick), every other parameter kept
    $effect(() => {
        const ax = x, ay = y;
        if (!written || written === `${ax}|${ay}`) return;
        written = `${ax}|${ay}`;
        const url = new URL(window.location.href);
        url.searchParams.set('x', ax);
        url.searchParams.set('y', ay);
        history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    });
    const extras = $derived(scatterExtras(props.points, x, y, props.subject, props.noun ?? 'player'));
    async function copy() {
        try { await navigator.clipboard.writeText(window.location.href); copied = true; setTimeout(() => (copied = false), 2000); } catch { /* no clipboard: the address bar has it */ }
    }
</script>

<div data-flag="bball-scatter-extras">
    <div class="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
        <h2 class="h6 mb-0" id="nba-scatter-title">{extras.title}</h2>
        <button type="button" class="btn btn-sm btn-outline-secondary" onclick={copy} aria-live="polite">{copied ? 'Copied' : 'Copy link'}</button>
    </div>
    <ScatterExplorer {...props} bind:x bind:y quadrants={extras.quadrants} />
    <p class="small text-muted mb-0" id="nba-scatter-summary">{extras.summary}</p>
</div>
