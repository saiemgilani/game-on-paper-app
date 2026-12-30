// Reuse the compact list rendered at both breakpoints. Leave the original
// cards, time slots, sort, and My teams' hide/show logic entirely intact.
export function initGamePins(doc: Document, storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
    const root = doc.querySelector<HTMLElement>('[data-flag="scoreboard-pins"]');
    if (!root || root.dataset.ready) return;
    const { league, season } = root.dataset;
    if (!['cfb', 'nfl'].includes(league ?? '') || !season || !/^\d{4}$/.test(season)) return;
    const key = 'gop:pins:' + league + ':' + season;
    const details = root.querySelector('details');
    const picker = root.querySelector('fieldset');
    const list = root.querySelector('ul');
    const clear = root.querySelector('button');
    const notice = root.querySelector<HTMLElement>('[data-notice]');
    // A cached page may still have an earlier version of the picker.
    if (!details || !picker || !list || !clear || !notice) return;
    let memoryOnly = false;
    const load = () => {
        const ids = new Set<string>();
        try {
            const raw: unknown = JSON.parse(storage().getItem(key) ?? '[]');
            // A suspended tab may resume against a newer storage format.
            // Preserve its current selection without replacing that record.
            if (!Array.isArray(raw)) {
                memoryOnly = true;
                return ids;
            }
            for (const id of raw) {
                // Structured entries can belong to a newer version. Keep the
                // readable IDs on first load, but do not flatten that record.
                if (id !== null && typeof id === 'object') memoryOnly = true;
                if (typeof id === 'string' && /^\d{1,12}$/.test(id)) ids.add(id);
            }
        } catch { memoryOnly = true; }
        return ids;
    };
    let ids = load();
    function refreshIds() {
        if (memoryOnly) return;
        const fresh = load();
        if (!memoryOnly) ids = fresh;
    }
    const choices = new Map<string, { checkbox?: HTMLInputElement; banner: HTMLAnchorElement; label: string; href: string }>();
    for (const a of doc.querySelectorAll<HTMLAnchorElement>('.game-compact-list a.game-banner')) {
        const href = a.getAttribute('href') ?? '';
        const match = /^\/(?:preview\/)?(nfl\/)?game\/(\d{1,12})\/?$/.exec(href);
        if (!match || Boolean(match[1]) !== (league === 'nfl') || choices.has(match[2])) continue;
        const id = match[2];
        const text = (el?: Element) => el?.textContent?.trim().replace(/\s+/g, ' ') ?? '';
        const teams = Array.from(a.querySelectorAll('.gb-abbr'), el => {
            const copy = el.cloneNode(true) as Element;
            copy.querySelectorAll('.gb-ball,.gb-rank').forEach(n => n.remove());
            return text(copy);
        });
        if (teams.length !== 2 || !teams[0] || !teams[1]) continue;
        const scores = Array.from(a.querySelectorAll('.gb-pts'), text);
        const status = text(a.querySelector('.gb-mid') ?? undefined);
        const side = (i: number) => [teams[i], scores[i]].filter(Boolean).join(' ');
        const label = [side(0) + ' at ' + side(1), status].filter(Boolean).join(' · ');
        choices.set(id, { label, href, banner: a });
    }
    if (!choices.size) return;
    // Only the task-navigation preview supplies a stable deep link.
    const linked = root.id === 'game-pins';
    // A college slate can contain a hundred games. Do not mount two nodes
    // per choice on a scoreboard that may never open the picker.
    let filterChoices: (() => void) | undefined;
    const populate = () => {
        if (!details.open || picker.querySelector('input')) return;
        details.removeEventListener('toggle', populate);
        if (linked) {
            const field = doc.createElement('input');
            field.className = 'form-control mb-2';
            field.type = 'search';
            field.placeholder = 'Find a team on this scoreboard';
            field.setAttribute('aria-label', field.placeholder);
            const results = doc.createElement('span');
            results.className = 'd-block text-muted small mb-2';
            results.setAttribute('role', 'status');
            details.insertBefore(field, picker);
            details.insertBefore(results, picker);
            const mine = doc.querySelector('[data-my-teams-view="mine"]');
            filterChoices = () => {
                const query = field.value.trim().toLowerCase();
                const tokens = query.split(/\s+/);
                const filtering = mine?.getAttribute('aria-pressed') === 'true';
                let visible = 0;
                for (const { label, checkbox, banner } of choices.values()) {
                    if (!checkbox) continue;
                    const row = checkbox.parentElement!;
                    // Keep every pin editable. A search still covers the entire
                    // slate without changing My teams or its saved selection.
                    // Scores separate the teams in each label. Accept either order.
                    const text = label.toLowerCase();
                    const hidden = query ? !tokens.every(word => text.includes(word)) : filtering && banner.hidden && !checkbox.checked;
                    if (hidden && doc.activeElement === checkbox) field.focus();
                    row.hidden = hidden;
                    row.classList.toggle('d-block', !hidden);
                    if (!hidden) visible++;
                }
                const narrowed = !query && visible < choices.size;
                const message = query || narrowed ? visible + ' of ' + choices.size + ' games' +
                    (narrowed ? '. Showing My teams and pinned games. Search all games above.' : '') : '';
                if (results.textContent !== message) results.textContent = message;
            };
            field.addEventListener('input', filterChoices);
            details.addEventListener('keydown', event => {
                if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                const typing = event.target === field;
                if (!typing && !picker.contains(event.target as Node)) return;
                if (event.key === 'Escape') {
                    event.preventDefault();
                    if (!typing) field.focus();
                    else if (field.value) {
                        field.value = '';
                        filterChoices?.();
                    } else {
                        details.open = false;
                        details.querySelector('summary')?.focus();
                    }
                    return;
                }
                const boundary = !typing && (event.key === 'Home' || event.key === 'End');
                if (!boundary && event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && !(typing && event.key === 'Enter')) return;
                const boxes = Array.from(picker.querySelectorAll<HTMLInputElement>('label:not([hidden]) input'));
                const index = boxes.findIndex(box => box === event.target);
                const next = boundary ? boxes.at(event.key === 'Home' ? 0 : -1)
                    : event.key === 'ArrowUp' ? (typing ? boxes.at(-1) : boxes[index - 1] ?? field) : boxes[index + 1];
                if (next) {
                    event.preventDefault();
                    next.focus();
                }
            });
            // My teams sets aria-pressed after applying the filter, including
            // when a saved team list arrives after the picker opened.
            if (mine && doc.defaultView) new doc.defaultView.MutationObserver(filterChoices)
                .observe(mine, { attributes: true, attributeFilter: ['aria-pressed'] });
        }
        for (const [id, choice] of choices) {
            const row = doc.createElement('label');
            row.className = 'd-block py-2 px-1';
            if (linked) row.style.minHeight = '44px';
            const checkbox = doc.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'me-2';
            checkbox.checked = ids.has(id);
            checkbox.addEventListener('change', () => save(id, checkbox.checked));
            choice.checkbox = checkbox;
            row.appendChild(checkbox);
            row.appendChild(doc.createTextNode(choice.label));
            picker.appendChild(row);
        }
        filterChoices?.();
    };
    let hadPins = false;
    const render = () => {
        // A storage event from another tab must not throw a keyboard user
        // back to the top of the scoreboard. Keep surviving links in place.
        const prior = Array.from(list.querySelectorAll('a'));
        const focused = prior.findIndex(a => a === doc.activeElement);
        let cursor = list.firstElementChild;
        for (const [id, choice] of choices) {
            const pinned = ids.has(id);
            if (choice.checkbox) choice.checkbox.checked = pinned;
            if (cursor?.getAttribute('data-game') === id) {
                const previous = cursor;
                cursor = cursor.nextElementSibling;
                if (!pinned) previous.remove();
                continue;
            }
            if (!pinned) continue;
            const row = doc.createElement('li');
            row.dataset.game = id;
            const link = doc.createElement('a');
            link.className = 'btn btn-sm btn-outline-primary text-start text-nowrap';
            link.textContent = choice.label;
            link.href = choice.href;
            row.appendChild(link);
            list.insertBefore(row, cursor);
        }
        filterChoices?.();
        const count = list.childElementCount;
        if (focused >= 0 && !prior[focused].isConnected) {
            const replacement = list.children[Math.min(focused, count - 1)]?.querySelector('a');
            (replacement ?? details.querySelector('summary'))?.focus();
        }
        if (!count && doc.activeElement === clear) details.querySelector('summary')?.focus();
        clear.disabled = !count;
        if (count) hadPins = true;
        const message = (count ? count + ' pinned here. ' : hadPins ? 'No pins left on this page. ' : '') +
            (memoryOnly ? 'Storage unavailable. Pins last until reload.' : '');
        // Avoid re-announcing the same pinned count on every tab switch.
        if (notice.textContent !== message) notice.textContent = message;
    };
    // A foreground or storage event can arrive before Web Locks grants a
    // pending write. The last writer rereads storage and renders the merged
    // selection, so earlier renders must not reset the checkboxes.
    const pending = new Set<() => void>();
    let requests: AbortController | undefined;
    // One atomic write keeps clear all-or-nothing and remains compatible
    // with older tabs. Re-read inside the lock, even before a storage event.
    function save(id?: string, checked = false) {
        const update = () => {
            if (!pending.delete(update)) return;
            refreshIds();
            if (!id) choices.forEach((_, game) => ids.delete(game));
            else if (checked) ids.add(id);
            else ids.delete(id);
            if (!memoryOnly) {
                try { storage().setItem(key, JSON.stringify([...ids])); }
                catch { memoryOnly = true; }
            }
            if (!pending.size) render();
        };
        pending.add(update);
        // A later request can fail while an earlier one is still queued.
        // Apply every pending edit locally in click order. Late grants find
        // no pending callback and cannot repeat or persist these edits.
        const fallback = () => {
            if (!pending.has(update)) return;
            refreshIds();
            memoryOnly = true;
            // No later edit on this page will use storage. Release every
            // queued request without waiting for a suspended tab to wake.
            requests?.abort();
            for (const write of pending) write();
        };
        if (memoryOnly) return fallback();
        try {
            const locks = doc.defaultView?.navigator.locks;
            if (!locks) return pending.size === 1 ? update() : fallback();
            // Another tab can be suspended while holding the lock. Keep
            // this slate usable without ever writing outside that lock.
            requests ??= new AbortController();
            const request = locks.request(key, { signal: requests.signal }, update);
            const timeout = setTimeout(fallback, 5000);
            void request.catch(fallback).finally(() => clearTimeout(timeout));
        } catch {
            fallback();
        }
    }
    function sync() {
        if (memoryOnly || pending.size) return;
        refreshIds();
        render();
    }
    doc.defaultView?.addEventListener('storage', event => {
        if (event.key === null || event.key === key) sync();
    });
    // A history restore can skip events fired by another tab during suspension.
    doc.defaultView?.addEventListener('pageshow', event => {
        if (event.persisted) sync();
    });
    // Switching apps can suspend a tab without a history transition.
    doc.addEventListener('resume', sync);
    doc.addEventListener('visibilitychange', () => {
        if (doc.visibilityState === 'visible') sync();
    });
    clear.addEventListener('click', () => save());
    root.dataset.ready = 'true';
    render();
    details.addEventListener('toggle', populate);
    if (linked) {
        const openLinkedPicker = () => {
            if (doc.location.hash === '#game-pins') details.open = true;
        };
        // Re-selecting the same fragment does not fire hashchange. Clear
        // only this fragment on close, keeping the page and history state.
        details.addEventListener('toggle', () => {
            if (details.open || doc.location.hash !== '#game-pins') return;
            const history = doc.defaultView?.history;
            const page = new URL(doc.location.href);
            page.hash = '';
            // A throttled or suspended tab can reject a history write.
            // Leave the fragment and scroll position alone in that case.
            try { history?.replaceState(history.state, '', page); }
            catch { /* the picker is still usable from its summary */ }
        });
        doc.defaultView?.addEventListener('hashchange', openLinkedPicker);
        openLinkedPicker();
    }
    populate();
    root.classList.remove('invisible');
}
