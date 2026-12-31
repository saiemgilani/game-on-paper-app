<script module lang="ts">
    /** The option the arrow keys land on: wraps at both ends, and from none (-1) goes to an end. */
    export function moveActive(i: number, delta: number, n: number): number {
        if (n <= 0) return -1;
        if (i < 0) return delta > 0 ? 0 : n - 1;
        return (i + delta + n) % n;
    }
</script>

<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { allPagesLink, toolSearch } from './toolSearch';
    import { carryAdminParams } from '../../utils/adminView';
    import { keepPreviewSurface } from '../../utils/preview';

    // Local tools come from the preview directory. The API still supplies only
    // teams, players and games. Keep the island free of the server registry.
    type Hit = { type: 'tool' | 'team' | 'player' | 'game'; id: string; label: string; sublabel: string; href: string; logo?: string; logoDark?: string };
    const GROUPS = [['team', 'Teams'], ['player', 'Players'], ['game', 'Games']] as const;

    const { league = 'cfb' } = $props();

    let q = $state('');
    let hits: Hit[] = $state([]);
    let pages: { doc: Document; league: string } | undefined = $state.raw(); // the regrouped menu's page list
    // No placeholder for another group on public pages or before a matching query.
    const groups = $derived(hits[0]?.type === 'tool' ? [['tool', pages ? 'Pages' : 'Tools'] as const, ...GROUPS] : GROUPS);
    let failed = $state(false);
    let returnTo: HTMLElement | null = null;
    let answered = $state(''); // the query `hits` answers
    let open = $state(false);
    let active = $state(-1);
    const showing = $derived(open && answered !== '');

    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    let goWhenAnswered = false;

    // From sm to lg the expanded nav row has no room for the box, so a magnifier button opens
    // it as a panel under the nav instead. Phones (in the collapsed menu) and xl rows show the
    // box inline and never see the button.
    let panel = $state(false);
    let toggle: HTMLButtonElement;
    let form: HTMLFormElement;
    let input: HTMLInputElement;

    // The regrouped menu's list of every page, asked for once, when the box is first used.
    let asked: Promise<void> | undefined;
    let missed = false; // it failed once: later searches ask again without waiting for it
    function readPages(): Promise<void> | undefined {
        const link = allPagesLink(document);
        if (!link || pages) return;
        return (asked ??= (async () => {
            try {
                const res = await fetch(keepPreviewSurface(link.getAttribute('href')!, window.location.pathname), { signal: AbortSignal.timeout(4000) });
                if (res.ok) pages = { doc: new DOMParser().parseFromString(await res.text(), 'text/html'), league };
            } catch { /* the next search asks again */ }
            missed = !pages;
            asked = undefined;
        })());
    }

    onMount(() => {
        if (allPagesLink(document)) input.placeholder = 'Teams, players, pages';
        if (document.querySelector('.task-ready #task-navigation')) {
            input.placeholder = 'Teams, players, tools';
            for (const control of [input, toggle]) {
                control.setAttribute('aria-keyshortcuts', 'Control+k Meta+k');
                control.title = 'Search teams, players and tools (Ctrl+K or Command+K)';
            }
        }
        return () => {
            clearTimeout(timer);
            ctrl?.abort();
        };
    });

    async function openPanel() {
        panel = true;
        await tick();
        input.focus();
    }

    function closePanel(refocus: boolean) {
        panel = false;
        open = false;
        active = -1;
        goWhenAnswered = false;
        const previous = returnTo;
        returnTo = null;
        if (refocus) (previous?.isConnected ? previous : toggle).focus();
    }

    // A click outside closes the panel; focus goes back to the button unless the click
    // landed on something that takes focus itself.
    function onDocumentClick(e: MouseEvent) {
        const t = e.target as Element;
        if (!panel || form.contains(t) || toggle.contains(t)) return;
        closePanel(!t.closest?.('a, button, input, select, textarea, [tabindex]'));
    }

    async function search(term: string) {
        ctrl?.abort();
        const request = new AbortController();
        ctrl = request;
        let tools: Hit[] = [], next: Hit[] = [];
        // an admin's per-request ?admin_view= / ?flags= go to the API, or the box an override
        // rendered would 404, and onto every hit, or a hit the override surfaced would lead
        // to a gated 404 (the middleware reads them only for an admin session)
        const page = window.location.search;
        // Keep local matches usable during a slow or unavailable API read.
        if (failed) {
            // A retry has no answer yet. Do not flash an empty result while waiting.
            answered = '';
            failed = false;
            open = true;
        }
        active = -1;
        // Teams, players and games never wait for the page list; an Enter does, the first time, since a page comes first.
        const reading = readPages();
        let landed = false, waiting = !!reading && !missed;
        /** Shows what has answered so far; true when a waiting Enter was followed. */
        const show = (): boolean => {
            const found = waiting ? [] : toolSearch(document, term, pages).map(h => ({ ...h, href: carryAdminParams(h.href, page) }));
            if (active >= 0) active += found.length - tools.length;
            tools = found;
            if (!tools.length && (!landed || (waiting && !next.length))) return false; // no "no matches" before both have answered
            hits = [...tools, ...next];
            answered = term;
            if (!goWhenAnswered || waiting || !(landed || tools.length)) return false;
            goWhenAnswered = false;
            if (hits[0]) go(hits[0].href);
            return !!hits[0];
        };
        void reading?.then(() => {
            waiting = false;
            if (!request.signal.aborted) show();
        });
        if (show()) return;
        let available = false;
        const url = carryAdminParams(`/api/search?${new URLSearchParams({ q: term, league })}`, page);
        try {
            const res = await fetch(url, { signal: request.signal });
            if (res.ok && res.headers.get('X-GOP-Search') !== 'unavailable') {
                next = ((await res.json()) as Hit[]).map((h) => ({ ...h, href: carryAdminParams(h.href, page) }));
                available = true;
            }
        } catch (e) {
            if ((e as Error).name === 'AbortError') return;
        }
        if (request.signal.aborted) return;
        failed = !available && !!document.querySelector('.task-ready #task-navigation');
        landed = true;
        show();
    }

    // A tap or click on a result is a link, which Footer.astro keeps on /preview; Enter
    // navigates from script, so it keeps the surface itself.
    function go(href: string) {
        if (href.endsWith('#game-pins') || href.endsWith('#my-teams')) closePanel(false); // a same-page tool may only update the hash
        window.location.href = keepPreviewSurface(href, window.location.pathname);
    }

    function oninput() {
        clearTimeout(timer);
        ctrl?.abort();
        // A result always belongs to exactly one query. A tap during
        // debounce must never open a team from the previous answer.
        goWhenAnswered = false;
        active = -1;
        open = true;
        const term = q.trim();
        failed = false;
        hits = [];
        answered = '';
        if (term.length < 2) return;
        timer = setTimeout(() => search(term), 150);
    }

    function onkeydown(e: KeyboardEvent) {
        if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        // Esc dismisses an Enter still waiting for its answer, whether or not the list is showing
        if (e.key === 'Escape') goWhenAnswered = false;
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) {
            e.preventDefault();
            open = true;
            active = moveActive(active, e.key === 'ArrowDown' ? 1 : -1, hits.length);
            void tick().then(() => form.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
        } else if (e.key === 'Escape' && open && (showing || q.trim().length >= 2)) {
            // first Esc closes the list; only a second one gets the search field's native clear
            e.preventDefault();
            open = false;
            active = -1;
        }
    }

    // Enter (or a phone keyboard's search key) follows the highlighted hit, else the top one.
    // Pressed before the answer is in, it searches now and goes when the answer lands.
    function onsubmit(e: SubmitEvent) {
        e.preventDefault();
        const term = q.trim();
        if (term.length < 2) return;
        if (answered === term && (!failed || hits.length)) {
            const hit = hits[active] ?? hits[0];
            if (hit) go(hit.href);
            return;
        }
        clearTimeout(timer);
        goWhenAnswered = true;
        search(term);
    }

    // Esc closes the panel. It is caught on window, in the capture phase: the panel is a
    // .dropdown-menu, and Bootstrap's capture-phase keydown handler on document stops an Esc
    // inside a menu (then fails, as this one has no data-bs-toggle) before the input sees it.
    function onWindowKeydown(e: KeyboardEvent) {
        // Leave editor shortcuts and modal focus traps alone. A shortcut works
        // in the task preview only, whether the form is inline or in a panel.
        if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
            && !e.defaultPrevented && !e.isComposing && !e.repeat && e.target instanceof HTMLElement
            && !e.target.isContentEditable && !e.target.closest('input,textarea,select,[role="textbox"]')
            && document.querySelector('.task-ready #task-navigation') && !document.querySelector('dialog[open],.modal.show,[role="dialog"][aria-modal="true"]:not([hidden])')) {
            e.preventDefault();
            returnTo = e.target === document.body ? document.querySelector<HTMLElement>('#task-strip a') : e.target;
            if (input.getClientRects().length) input.focus();
            else void openPanel();
            return;
        }
        if (e.isComposing || e.key !== 'Escape' || (!panel && !returnTo) || !form.contains(e.target as Node)) return;
        e.preventDefault();
        e.stopPropagation();
        closePanel(true);
    }

    function onfocusout(e: FocusEvent) {
        const to = e.relatedTarget as Node | null;
        if (form.contains(to)) return;
        returnTo = null;
        open = false;
        active = -1;
        // leaving the box dismisses a pending Enter: a late answer must not navigate
        goWhenAnswered = false;
        // tabbing out of the panel closes it (a click outside is onDocumentClick's)
        if (panel && to && !toggle.contains(to)) panel = false;
    }
</script>

<svelte:document onclick={onDocumentClick} />
<svelte:window onkeydowncapture={onWindowKeydown} />

<!-- the nav's own button style: the phone menu toggle is btn-sm btn-outline-primary too -->
<button
    type="button"
    class="btn btn-sm btn-outline-primary d-none d-sm-inline-block d-xl-none"
    aria-label="Open search"
    aria-expanded={panel}
    aria-controls="site-search-form"
    bind:this={toggle}
    onclick={() => (panel ? closePanel(false) : openPanel())}
>
    <i class="bi bi-search" aria-hidden="true"></i>
</button>
<!-- inline on phones and xl rows; hidden from sm to lg until the button opens it as a
     right-aligned dropdown panel under the nav. In the panel the input is w-auto, so its
     size attribute sets the panel's width (~350px) -->
<form
    role="search"
    id="site-search-form"
    class={panel ? 'dropdown-menu dropdown-menu-end show p-2' : 'd-sm-none d-xl-block'}
    data-bs-popper={panel ? 'none' : undefined}
    bind:this={form}
    onsubmit={onsubmit}
    onfocusin={() => { open = true; void readPages(); }}
    {onfocusout}
>
    <!-- 16px text (no zoom on focus) and 50px tall in the phone menu, 34px on a desktop row.
         The utilities pin it on every page: base.css, which GenericPage loads and the
         scoreboard does not, strips a navbar input's border and re-pads it -->
    <input
        type="search"
        id="site-search-input"
        class="form-control border px-3 py-2 py-xl-0 lh-lg"
        class:w-auto={panel}
        size={panel ? 28 : 16}
        role="combobox"
        aria-label="Search"
        aria-autocomplete="list"
        aria-controls="site-search-results"
        aria-expanded={showing}
        aria-activedescendant={showing && active >= 0 ? `site-search-option-${active}` : undefined}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="search"
        placeholder="Search"
        bind:value={q}
        bind:this={input}
        {oninput}
        {onkeydown}
    />
    <!-- static in the phone nav (.navbar-nav .dropdown-menu), so the results push the
         links down instead of being clipped; mousedown keeps focus in the input, so a
         tap lands on the link before the list closes -->
    <div
        class="dropdown-menu dropdown-menu-end w-100"
        class:show={showing}
        class:position-static={panel}
        class:border-0={panel}
        id="site-search-results"
        role="listbox"
        aria-label="Search results"
        data-bs-popper="none"
        tabindex="-1"
        onmousedown={(e) => e.preventDefault()}
    >
        {#if !hits.length}
            <span class="dropdown-item-text text-muted" role={failed ? 'status' : undefined}>{failed ? 'Search unavailable. Press Enter to retry.' : 'No results'}</span>
        {/if}
        {#each groups as [type, name] (type)}
            {@const group = hits.filter((h) => h.type === type)}
            {#if group.length}
                <div role="group" aria-labelledby="site-search-group-{type}">
                    <h6 class="dropdown-header" id="site-search-group-{type}">{name}</h6>
                    {#each group as hit (hit.href)}
                        {@const i = hits.indexOf(hit)}
                        <a
                            class="dropdown-item text-wrap d-flex align-items-center"
                            class:active={i === active}
                            href={hit.href}
                            id="site-search-option-{i}"
                            role="option"
                            onclick={() => closePanel(false)}
                            aria-selected={i === active}
                        >
                            <!-- teams only (the API sends no logo for a game or a player), 20px like the
                                 leaderboards' logos; the dark art and the overrides come resolved from
                                 the API, as DarkModeLogos.astro would emit them -->
                            {#if hit.logo}
                                <picture class="flex-shrink-0 me-2">
                                    <source media="(prefers-color-scheme: dark)" srcset={hit.logoDark} />
                                    <img class="d-block" src={hit.logo} width="20" height="20" alt="" />
                                </picture>
                            {/if}
                            <span>
                                {hit.label}
                                {#if hit.sublabel}<span class="d-block small" class:text-muted={i !== active}>{hit.sublabel}</span>{/if}
                            </span>
                        </a>
                    {/each}
                </div>
            {/if}
        {/each}
    </div>
</form>
