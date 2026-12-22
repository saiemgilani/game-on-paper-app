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
    // the finished drawing as a PNG file, made as soon as a draw ends: Download and Share stay off until it is ready
    // (never a blank or stale canvas), and Share hands it over at once, inside the tap (iOS needs the gesture)
    let file = $state(null);
    let drawn = 0;
    // what the canvas shows, for a screen reader: every text the graphic draws
    const described = $derived(graphicOps(templates[pick], theme).flatMap((o) => (o.op === 'text' && o.text ? [o.text] : [])).join(', '));

    async function draw(template, th) {
        const run = ++drawn;
        file = null;
        error = '';
        try {
            // the site's Chivo, before the first measure, waited on for 3 s at most; without it the fallback face draws
            try { await Promise.race([document.fonts?.load('700 80px Chivo'), new Promise((r) => setTimeout(r, 3000))]); } catch { /* the fallback face */ }
            if (run !== drawn) return; // a newer pick started; let it draw
            const logos = await drawGraphic(canvas.getContext('2d'), graphicOps(template, th), th, undefined, () => run !== drawn);
            if (logos == null) return;
            canvas.dataset.logos = String(logos); // the evidence walkthrough checks the logos loaded
            const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (run !== drawn) return;
            if (!png) throw new Error('toBlob');
            file = new File([png], `${filename}-${template.id}.png`, { type: 'image/png' });
        } catch {
            if (run === drawn) error = 'The graphic could not be made.';
        }
    }
    // pick and theme are read here, before draw's first await, so a change redraws
    $effect(() => { const template = templates[pick], th = theme; if (dialog?.open) draw(template, th); });

    function open() {
        dialog.showModal();
        draw(templates[pick], theme);
    }
    function download() {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file);
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        track('Share Card', { via: 'graphic' });
    }
    async function share() {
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
            <div role="img" aria-label={described}>
                <canvas bind:this={canvas} width={GRAPHIC_W} height={GRAPHIC_H} class="d-block mx-auto border rounded" aria-hidden="true"></canvas>
            </div>
            {#if error}<p class="text-danger small mt-2 mb-0" role="alert">{error}</p>{/if}
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-outline-secondary" disabled={!file} onclick={download}>Download</button>
            <button type="button" class="btn btn-primary" disabled={!file} onclick={share}>Share</button>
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
