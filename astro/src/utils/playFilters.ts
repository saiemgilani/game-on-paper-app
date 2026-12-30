/**
 * Row pairing for the All Plays quarter filter.
 *
 * An expandable play is TWO table rows: the summary, and the collapsed detail
 * that Bootstrap toggles. Filtering or reordering has to move them together, or
 * a detail row ends up under a play it does not belong to.
 *
 * Kept out of the component so it can be tested without a DOM.
 */

/**
 * Group consecutive rows into `[summary]` or `[summary, detail]` runs.
 *
 * A detail row attaches to the summary before it. A leading detail row -- which
 * should never happen, but would silently mis-pair every row after it -- starts
 * its own group rather than being dropped.
 */
export function pairRows<T>(rows: T[], isDetail: (row: T) => boolean): T[][] {
    const pairs: T[][] = [];
    for (const row of rows) {
        if (isDetail(row) && pairs.length) pairs[pairs.length - 1].push(row);
        else pairs.push([row]);
    }
    return pairs;
}

/** Keep a play selection and its summary/detail pairs together across live updates. */
export function wirePlayFilters(document: Document): void {
    // This dropdown is the ONLY way to focus the plays on a player (review on
    // #267): the advanced box score's names used to carry a second, jump-here
    // affordance beside the link to the player page, and two interactions on one
    // name is one too many. It lists every player-role in the game anyway.
    for (const bar of document.querySelectorAll<HTMLElement>('[data-play-focus]')) {
        const target = bar.dataset.playFocus;
        const body = document.querySelector<HTMLElement>(`[data-plays-body="${target}"]`);
        const sel = bar.querySelector('select');
        const out = document.querySelector<HTMLElement>(`[data-focus-count="${target}"]`);
        if (!body || !sel) continue;

        let index: Record<string, string[]> | null = null;
        const readIndex = () => {
            index = null;
            try {
                const data = JSON.parse(bar.dataset.index || 'null');
                if (data && typeof data === 'object' && !Array.isArray(data) && Object.values(data).every(Array.isArray)) index = data;
            } catch { /* Preserve the complete play list if the index is incomplete. */ }
        };
        readIndex();

        // Rows come in [summary, detail] pairs; both must move together or a detail
        // row ends up under a play it does not belong to.
        const readPairs = () => pairRows([...body.children] as HTMLElement[], (row) => row.classList.contains('accordion-body'));
        let pairs = readPairs();
        const keyOf = (pair: HTMLElement[]) => {
            const href = pair[0].getAttribute('href') || '';
            const m = href.match(/-(\d+)$/);
            return m ? m[1] : '';
        };

        const filter = () => {
            const want = sel.value;
            let shown = 0;
            for (const pair of pairs) {
                const ok = !want || !index || (index[keyOf(pair)] || []).includes(want);
                if (ok) shown++;
                // Inline display, not a class or attribute needing a stylesheet: if the
                // CSS failed to load the filter would silently do nothing.
                const display = ok ? '' : 'none';
                for (const row of pair) if (row.style.display !== display) row.style.display = display;
            }
            const message = !want ? '' : index ? `${shown} of ${pairs.length} plays` : 'Filter unavailable. Showing all plays.';
            if (out && out.textContent !== message) out.textContent = message;
        };
        sel.addEventListener('change', filter);
        document.defaultView?.addEventListener('pageshow', event => { if (event.persisted) filter(); });
        if (sel.value) filter();

        // Reordering moves whole pairs and never touches `display`, so it composes with
        // the filter above: a hidden play stays hidden wherever it lands.
        const toggle = bar.querySelector<HTMLButtonElement>('[data-order-toggle]');
        const flip = () => {
            pairs.reverse();
            for (const pair of pairs) for (const row of pair) body.appendChild(row);
        };
        const opened = toggle?.getAttribute('aria-pressed');
        toggle?.addEventListener('click', () => {
            flip();
            const newestFirstNow = toggle.getAttribute('aria-pressed') !== 'true';
            toggle.setAttribute('aria-pressed', String(newestFirstNow));
            toggle.textContent = newestFirstNow ? 'Newest first' : 'Oldest first';
        });

        // a live page's refresh (utils/liveRefresh.ts) adds plays in the server's order: put that order back for it, then
        // read the rows again and give the reader their order and filter
        const flipped = () => toggle?.getAttribute('aria-pressed') !== opened;
        document.addEventListener('gop:refreshing', () => { if (flipped()) flip(); });
        document.addEventListener('gop:refreshed', () => {
            readIndex();
            pairs = readPairs();
            if (flipped()) flip();
            // A removed option resets the select but leaves old rows hidden.
            filter();
        });
    }
}
