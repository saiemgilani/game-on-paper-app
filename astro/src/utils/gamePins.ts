// Reuse the compact list rendered at both breakpoints. Leave the original
// cards, time slots, sort, and My teams' hide/show logic entirely intact.
export function initGamePins(doc: Document, storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
    const root = doc.querySelector<HTMLElement>('[data-flag="scoreboard-pins"]');
    if (!root || root.dataset.ready) return;
    const { league, season } = root.dataset;
    if (!['cfb', 'nfl'].includes(league ?? '') || !season || !/^\d{4}$/.test(season)) return;
    const key = 'gop:pins:' + league + ':' + season;
    const details = root.querySelector('details')!;
    const picker = root.querySelector('fieldset')!;
    const list = root.querySelector('ul')!;
    const clear = root.querySelector('button')!;
    const notice = root.querySelector<HTMLElement>('[data-notice]')!;
    let memoryOnly = false;
    const legacy = () => {
        const ids = new Set<string>();
        try {
            const raw: unknown = JSON.parse(storage().getItem(key) ?? '[]');
            if (Array.isArray(raw)) for (const id of raw) {
                if (typeof id === 'string' && /^\d{1,12}$/.test(id)) ids.add(id);
            }
        } catch { memoryOnly = true; }
        return ids;
    };
    const original = legacy();
    const ids = new Set(original);
    const choices = new Map<string, { checkbox?: HTMLInputElement; label: string; href: string }>();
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
        choices.set(id, { label, href });
    }
    if (!choices.size) return;
    // A college slate can contain a hundred games. Do not mount two nodes
    // per choice on a scoreboard that may never open the picker.
    function populate() {
        if (!details.open) return;
        details.removeEventListener('toggle', populate);
        for (const [id, choice] of choices) {
            const row = doc.createElement('label');
            row.className = 'd-block py-2 px-1';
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
    }
    function render() {
        list.replaceChildren();
        for (const [id, choice] of choices) {
            const pinned = ids.has(id);
            if (choice.checkbox) choice.checkbox.checked = pinned;
            if (!pinned) continue;
            const row = doc.createElement('li');
            const link = doc.createElement('a');
            link.className = 'btn btn-sm btn-outline-primary text-start text-nowrap';
            link.textContent = choice.label;
            link.href = choice.href;
            row.appendChild(link);
            list.appendChild(row);
        }
        const count = list.childElementCount;
        clear.disabled = !count;
        notice.textContent = (count ? count + ' pinned here. ' : '') +
            (memoryOnly ? 'Storage unavailable. Pins last until reload.' : '');
    }
    // One key per game. Concurrent edits to different games cannot overwrite
    // each other. A zero overrides a pin from the original per-season array.
    const gameKey = (id: string) => key + ':' + id;
    function refresh(id: string) {
        if (memoryOnly) return;
        try {
            const value = storage().getItem(gameKey(id));
            if (value === '1' || (value === null && original.has(id))) ids.add(id);
            else ids.delete(id);
        } catch { memoryOnly = true; }
    }
    function save(id?: string, checked = false) {
        for (const game of id ? [id] : choices.keys()) {
            if (!id && !ids.has(game)) continue;
            if (checked) ids.add(game);
            else ids.delete(game);
            if (memoryOnly) continue;
            try { storage().setItem(gameKey(game), checked ? '1' : '0'); }
            catch { memoryOnly = true; }
        }
        render();
    }
    for (const game of choices.keys()) refresh(game);
    doc.defaultView?.addEventListener('storage', event => {
        if (memoryOnly) return;
        if (event.key === null || event.key === key) {
            original.clear();
            for (const game of legacy()) original.add(game);
            for (const game of choices.keys()) refresh(game);
        } else {
            if (!event.key.startsWith(key + ':')) return;
            const game = event.key.slice(key.length + 1);
            if (!choices.has(game)) return;
            refresh(game);
        }
        render();
    });
    clear.addEventListener('click', () => save());
    root.dataset.ready = 'true';
    render();
    details.addEventListener('toggle', populate);
    populate();
    root.classList.remove('invisible');
}
