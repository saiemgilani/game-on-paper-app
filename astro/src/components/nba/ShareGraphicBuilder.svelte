<script>
    // 'bball-share-builder' (preview), ACC-2026-0171 (A): build a 1080x1350 graphic from the page's own numbers
    // (basketball/shareGraphic.ts), then download it or share it as a file. A native <dialog>, as the Feedback sheet.
    import { GRAPHIC_H, GRAPHIC_W, drawGraphic, graphicOps } from '../../basketball/shareGraphic';
    import { track } from '../../utils/track';
    const { templates, filename } = $props();
    let dialog;
    let canvas;
    let pick = $state(0);
    let theme = $state('light');
    let error = $state('');
    // Download and Share wait for the drawing in progress, so they never save a blank or stale canvas
    let busy = $state(true);
    let drawn = 0;
    // what the canvas shows, for a screen reader: every text the graphic draws
    const described = $derived(graphicOps(templates[pick], theme).flatMap((o) => (o.op === 'text' && o.text ? [o.text] : [])).join(', '));

    async function draw(template, th) {
        const run = ++drawn;
        busy = true;
        error = '';
        try {
            // the site's Chivo, before the first measure; a browser without the Font Loading API draws the fallback
            try { await document.fonts?.load('700 80px Chivo'); } catch { /* the fallback face */ }
            if (run !== drawn) return; // a newer pick started; let it draw
            const logos = await drawGraphic(canvas.getContext('2d'), graphicOps(template, th), th, undefined, () => run !== drawn);
            if (logos != null) canvas.dataset.logos = String(logos); // the evidence walkthrough checks the logos loaded
        } catch {
            if (run === drawn) error = 'The graphic could not be drawn.';
        } finally {
            if (run === drawn) busy = false;
        }
    }
    // pick and theme are read here, before draw's first await, so a change redraws
    $effect(() => { const template = templates[pick], th = theme; if (dialog?.open) draw(template, th); });

    function open() {
        dialog.showModal();
        draw(templates[pick], theme);
    }
    const blob = () => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const name = () => `${filename}-${templates[pick].id}.png`;
    async function download() {
        const b = await blob();
        if (!b) { error = 'The image could not be made.'; return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = name();
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        track('Share Card', { via: 'graphic' });
    }
    async function share() {
        const b = await blob();
        if (!b) { error = 'The image could not be made.'; return; }
        const file = new File([b], name(), { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) {
            try {
                await navigator.share({ files: [file] });
                track('Share Card', { via: 'graphic' });
                return;
            } catch (e) {
                if (e?.name === 'AbortError') return;
            }
        }
        download(); // no file sharing here: save it instead
    }
</script>

<button class="btn btn-sm btn-outline-primary align-middle text-nowrap p-2" type="button" aria-haspopup="dialog" onclick={open} data-flag="bball-share-builder">
    Graphic
</button>
<dialog class="share-graphic p-0" bind:this={dialog} aria-label="Make a graphic" onclick={(e) => { if (e.target === dialog) dialog.close(); }}>
    <div class="modal-content">
        <div class="modal-header">
            <h2 class="modal-title fs-5">Make a graphic</h2>
            <button type="button" class="btn-close" aria-label="Close" onclick={() => dialog.close()}></button>
        </div>
        <div class="modal-body">
            <div class="d-flex flex-wrap gap-2 mb-3">
                {#if templates.length > 1}
                <select class="form-select form-select-sm w-auto" aria-label="Template" bind:value={pick}>
                    {#each templates as t, i}<option value={i}>{t.label}</option>{/each}
                </select>
                {/if}
                <div class="btn-group btn-group-sm" role="group" aria-label="Theme">
                    <button type="button" class="btn btn-outline-secondary" class:active={theme === 'light'} aria-pressed={theme === 'light'} onclick={() => (theme = 'light')}>Light</button>
                    <button type="button" class="btn btn-outline-secondary" class:active={theme === 'dark'} aria-pressed={theme === 'dark'} onclick={() => (theme = 'dark')}>Dark</button>
                </div>
            </div>
            <canvas bind:this={canvas} width={GRAPHIC_W} height={GRAPHIC_H} class="d-block mx-auto border rounded" role="img" aria-label={described}></canvas>
            {#if error}<p class="text-danger small mt-2 mb-0" role="alert">{error}</p>{/if}
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-outline-secondary" disabled={busy} onclick={download}>Download</button>
            <button type="button" class="btn btn-primary" disabled={busy} onclick={share}>Share</button>
        </div>
    </div>
</dialog>

<style>
    .share-graphic {
        border: 0;
        background: transparent;
        color: inherit; /* a dialog defaults to CanvasText, black even in dark mode */
        width: min(30rem, 100% - 2rem);
        max-height: calc(100% - 2rem);
    }
    .share-graphic .modal-content { overflow-y: auto; max-height: calc(100dvh - 2rem); }
    /* the 1080x1350 drawing, scaled to the sheet and short enough to keep the buttons in view */
    canvas { width: 100%; height: auto; max-height: 55dvh; object-fit: contain; }
    @media (max-width: 575.98px) {
        .share-graphic .btn, .share-graphic .form-select { min-height: 44px; }
        .share-graphic .btn-close { min-width: 44px; min-height: 44px; }
        .share-graphic { width: 100%; max-width: 100%; margin: auto 0 0; }
        .share-graphic .modal-content { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
    }
</style>
