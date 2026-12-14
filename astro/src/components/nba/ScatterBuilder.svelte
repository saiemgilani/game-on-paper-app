<!-- src/components/nba/ScatterBuilder.svelte -->
<script lang="ts">
    // 'bball-scatter-extras' (ACC-2026-0360): football's chart-builder extras around the basketball scatter. It adds a
    // generated title, the median crosshair's corner labels and a one-line summary, and keeps ?x=&y= in the URL so a
    // view can be shared (Copy link). The explorer itself is unchanged; with the flag off the route renders it alone.
    import { onMount, type ComponentProps } from 'svelte';
    import ScatterExplorer from './ScatterExplorer.svelte';
    import { axesFromQuery, scatterExtras, withAxes } from '../../nba/scatterExtras';
    import { SCATTER_DEFAULT, SCATTER_METRICS, type AxisMetric } from '../../nba/scatterMetrics';

    let props: ComponentProps<typeof ScatterExplorer> = $props();
    const metrics = $derived(props.metrics ?? SCATTER_METRICS);
    // svelte-ignore state_referenced_locally -- the server's defaults are the first view; the URL and the pickers own the axes after that
    let x = $state<AxisMetric>((props.initial ?? SCATTER_DEFAULT).x);
    // svelte-ignore state_referenced_locally
    let y = $state<AxisMetric>((props.initial ?? SCATTER_DEFAULT).y);
    // the axes last in the URL (or opened with): nothing is written until a pick changes them
    let written = '';
    // the Copy link button's state: 'copied' after a write, else the URL itself (no clipboard: copy it by hand)
    let copyState = $state<'' | 'copied' | 'failed'>('');
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the season picker's options and the college conference form carry the axes too, so either keeps them (the next
    // view drops any it lacks); the players/teams form does not: the two views have different axes
    const carryAxes = (ax: AxisMetric, ay: AxisMetric) => {
        for (const o of document.querySelectorAll<HTMLOptionElement>('#nba-season option')) o.value = withAxes(o.value, ax, ay);
        // the medians form (ACC-2026-0374) keeps the axes too: switching medians is the same plot
        for (const id of ['#nba-conference', '#nba-medians']) {
            const form = document.querySelector<HTMLSelectElement>(id)?.form;
            if (!form) continue;
            for (const [k, v] of [['x', ax], ['y', ay]] as const) {
                let input = form.querySelector<HTMLInputElement>(`input[type="hidden"][name="${k}"]`);
                if (!input) { input = document.createElement('input'); input.type = 'hidden'; input.name = k; form.append(input); }
                input.value = v;
            }
        }
    };

    onMount(() => {
        // a shared link's axes (any other value keeps the defaults)
        const asked = axesFromQuery(window.location.search, metrics);
        if (asked.x) x = asked.x;
        if (asked.y) y = asked.y;
        written = `${x}|${y}`;
        if (asked.x || asked.y) carryAxes(x, y);
    });
    // the axes ride in the URL (replaceState: no history entry per pick), every other parameter kept
    $effect(() => {
        const ax = x, ay = y;
        if (!written || written === `${ax}|${ay}`) return;
        written = `${ax}|${ay}`;
        history.replaceState(history.state, '', withAxes(window.location.pathname + window.location.search + window.location.hash, ax, ay));
        carryAxes(ax, ay);
    });
    const extras = $derived(scatterExtras(props.points, x, y, props.subject, props.noun ?? 'player', props.medians));
    async function copy() {
        try { await navigator.clipboard.writeText(window.location.href); copyState = 'copied'; } catch { copyState = 'failed'; }
        clearTimeout(timer);
        timer = setTimeout(() => (copyState = ''), copyState === 'copied' ? 2000 : 8000);
    }
</script>

<div data-flag="bball-scatter-extras" role="figure" aria-labelledby="nba-scatter-title" aria-describedby="nba-scatter-summary">
    <div class="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
        <h2 class="h6 mb-0" id="nba-scatter-title">{extras.title}</h2>
        <button type="button" class="btn btn-sm btn-outline-secondary" onclick={copy} aria-live="polite">{copyState === 'copied' ? 'Copied' : 'Copy link'}</button>
    </div>
    {#if copyState === 'failed'}
        <!-- ShareButton's fallback: no clipboard, so the link to copy by hand -->
        <label class="d-block small text-muted mb-2">Copy this link:
            <input type="text" class="form-control form-control-sm" readonly value={window.location.href} onfocus={(e) => e.currentTarget.select()} />
        </label>
    {/if}
    <ScatterExplorer {...props} bind:x bind:y quadrants={extras.quadrants} />
    <!-- football's #chart-summary: for screen readers; the chart's footnote already says it on screen -->
    <p class="visually-hidden" id="nba-scatter-summary">{extras.summary}</p>
</div>
