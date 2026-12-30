<script>
    import { onDestroy, tick } from 'svelte';
    import { shareLink } from '../../utils/shareLink';
    import { track } from "../../utils/track";
    // 'share-card' (preview): share the game's link, or the ?spoilers=off link
    // whose preview leaves the score out. The Web Share sheet where the browser
    // has one; otherwise the link is copied and a toast says so. The menu opens
    // and closes itself because the pregame page loads no Bootstrap JS.
    // Without `spoilerFreeUrl` (a basketball player or team page, 'bball-share-card')
    // there is nothing to hide: the button shares the link at once, no menu.
    const { url, spoilerFreeUrl, label = false } = $props();
    let open = $state(false);
    let toast = $state('');
    let manual = $state('');
    let pending = $state(false);
    let root, trigger, timer;
    let field = $state();
    let request;

    onDestroy(() => {
        request?.abort();
        clearTimeout(timer);
    });

    function dismiss(restoreFocus = true) {
        request?.abort();
        open = false;
        manual = '';
        if (restoreFocus) trigger?.focus();
    }

    async function share(href) {
        if (pending) return;
        dismiss();
        clearTimeout(timer);
        toast = '';
        pending = true;
        track('Share Card');
        request = new AbortController();
        const result = await shareLink(href, navigator, request.signal);
        pending = false;
        if (request.signal.aborted) return;
        if (result === 'copied') {
            toast = 'Link copied';
            timer = setTimeout(() => (toast = ''), 3000);
        } else if (result === 'manual') {
            manual = href;
            await tick();
            if (field && document.activeElement === trigger) {
                field.focus();
                field.select();
            }
        }
    }
</script>

<svelte:window
    onclick={(e) => { if (!root.contains(e.target)) dismiss(false); }}
    onkeydown={(e) => { if (e.key === 'Escape' && (open || manual || pending) && root.contains(e.target)) dismiss(); }}
/>
<div class="dropdown" bind:this={root}>
    <button class="btn btn-sm btn-outline-primary align-middle text-nowrap p-2" type="button" aria-label="Share" bind:this={trigger} aria-haspopup={spoilerFreeUrl ? 'true' : undefined} aria-disabled={pending || undefined} aria-expanded={spoilerFreeUrl ? open : undefined} onclick={() => {
        if (pending) return;
        manual = '';
        if (spoilerFreeUrl) open = !open;
        else share(url);
    }}>
        <!-- Bootstrap Icons' share.svg inline, not <i class="bi-share">: Fanboy's
             Social list (in Safari/uBlock/AdGuard annoyance blockers) hides `.bi-share`,
             which left an empty button. Keep the bi-share class off this element. -->
        <svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style="vertical-align: -.125em"><path d="M13.5 1a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3M11 2.5a2.5 2.5 0 1 1 .603 1.628l-6.718 3.12a2.5 2.5 0 0 1 0 1.504l6.718 3.12a2.5 2.5 0 1 1-.488.876l-6.718-3.12a2.5 2.5 0 1 1 0-3.256l6.718-3.12A2.5 2.5 0 0 1 11 2.5m-8.5 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3m11 5.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3"/></svg>{label ? ' Share' : ''}
    </button>
    {#if spoilerFreeUrl}
    <ul class={['dropdown-menu dropdown-menu-end', { show: open }]} data-bs-popper="static">
        <li><button class="dropdown-item" type="button" onclick={() => share(url)}><i class="bi-link-45deg me-2"></i>Share link</button></li>
        <li>
            <button class="dropdown-item" type="button" onclick={() => share(spoilerFreeUrl)}>
                <i class="bi-eye-slash me-2"></i>Share without the score
                <span class="d-block text-muted small ms-4 mt-1">Preview hides the score</span>
            </button>
        </li>
    </ul>
    {/if}
    {#if manual}
        <div class="dropdown-menu dropdown-menu-end show p-2" data-bs-popper="static">
            <label class="form-label">Copy this link
                <input class="form-control" bind:this={field} readonly value={manual} onclick={() => field.select()} />
            </label>
            <button type="button" class="btn btn-sm btn-outline-secondary" onclick={() => dismiss()}>Close</button>
        </div>
    {:else if toast}
        <div class="toast show position-fixed bottom-0 end-0 m-3" role="status" aria-live="polite"><div class="toast-body">{toast}</div></div>
    {/if}
</div>

<style>
    /* above the phone's sticky section nav (base.css .game-nav-sticky, 1020), which
       the menu opens over; Bootstrap's 1000 put the menu under it */
    .dropdown-menu {
        z-index: 1030;
    }
</style>
