/**
 * 'game-live-refresh' (ACC-2026-0495): a live football game page takes each new render in place instead of reloading. Once a
 * minute it fetches its own address, compares that render with the last one the server sent and changes only what the server
 * changed, so whatever the reader did since (an open panel, a sorted or filtered table, a picked period, the scroll) stays.
 *
 * Two trees are kept: `base`, the server's last render, and the live page. SNAPSHOT_SCRIPT copies the page as the parser
 * leaves it, before any deferred script touches it, and pairs each copied node with the live one; every change is made to
 * both. A Svelte island is not entered: it gets its new props, as Astro's view transitions hand them over, and keeps its state.
 *
 * Page scripts that hold a list of rows listen on `document` for 'gop:refreshing' (put the server's order back) and
 * 'gop:refreshed' (read the rows again).
 */
export const LIVE_ID = 'live-refresh';
/** The cadence of the reload this replaces (public/assets/js/auto-update.js), jitter included. */
export const LIVE_EVERY_MS = 60_000;
export const LIVE_JITTER_MS = 6_000;
/** A render that has not answered in this long is given up; the next turn tries again. */
export const LIVE_DEADLINE_MS = 45_000;

export interface LivePair { base: HTMLElement; live: WeakMap<Node, Node> }

/** Last in the body. The copy lives in a document of its own: no image in it loads and no island in it runs. */
export const SNAPSHOT_SCRIPT = `(function(){var live=new WeakMap(),base=document.implementation.createHTMLDocument('').importNode(document.body,true);
(function pair(a,b){live.set(b,a);if(a.nodeName!=='ASTRO-ISLAND')for(var x=a.firstChild,y=b.firstChild;x&&y;x=x.nextSibling,y=y.nextSibling)pair(x,y)})(document.body,base);
window.gopLive={base:base,live:live}})()`;

const ISLAND = 'ASTRO-ISLAND';
// scripts never run again, and a parser with scripting off (DOMParser) reads <noscript> differently
const SKIP = new Set(['SCRIPT', 'NOSCRIPT']);

// an event of the page's own window (a test's page has one of its own)
const announce = (at: Element | Document, name: string) => at.dispatchEvent(new (at.ownerDocument ?? (at as Document)).defaultView!.CustomEvent(name));

const isElement = (n: Node): n is Element => n.nodeType === 1;
/**
 * What an element is known by across renders: its id, a play or drive row's link, a menu option's value, a player table's
 * period, else the first id inside it. Without the middle ones a new option or period would be written over its neighbour,
 * and the reader's pick would point at something else.
 */
const keyOf = (n: Node): string => {
    if (!isElement(n)) return '';
    const own = n.id || n.getAttribute({ TR: 'href', OPTION: 'value' }[n.nodeName] ?? 'data-player-span');
    return own || n.querySelector('[id]')?.id || '';
};

/** Changes `pair` (and so the live page) to what `next` says; answers how many changes that took. */
export function patchLive(pair: LivePair, next: Element): number {
    const { live } = pair;
    let changes = 0;

    const setText = (base: CharacterData, data: string) => {
        const node = live.get(base) as CharacterData | undefined;
        const parent = base.parentNode && live.get(base.parentNode);
        base.data = data;
        changes++;
        if (node && node.parentNode === parent) node.data = data;
        // a script wrote over this text (a time in the reader's own zone): the new text goes where it stood
        else if (parent && base.parentNode!.childNodes.length === 1) parent.textContent = data;
    };

    const setAttributes = (base: Element, to: Element) => {
        const el = live.get(base) as Element;
        for (const name of new Set([...base.getAttributeNames(), ...to.getAttributeNames()])) {
            const was = base.getAttribute(name), now = to.getAttribute(name);
            if (was === now) continue;
            changes++;
            if (name === 'class') {
                // token by token: `show` on a panel the reader opened is not the server's to take away
                const [a, b] = [was, now].map((v) => new Set((v ?? '').split(/\s+/).filter(Boolean)));
                for (const c of a) if (!b.has(c)) el.classList.remove(c);
                for (const c of b) if (!a.has(c)) el.classList.add(c);
                if (now === null && el.classList.length === 0) el.removeAttribute(name);
            } else if (now === null) el.removeAttribute(name);
            else el.setAttribute(name, now);
            if (now === null) base.removeAttribute(name); else base.setAttribute(name, now);
        }
    };

    const insert = (parent: Node, node: Node, before: Node | null) => {
        const copy = parent.ownerDocument!.importNode(node, true);
        const home = live.get(parent)!;
        const added = home.ownerDocument!.importNode(node, true);
        const link = (a: Node, b: Node) => { // a live, b its base
            live.set(b, a);
            for (let x = a.firstChild, y = b.firstChild; x && y; x = x.nextSibling, y = y.nextSibling) link(x, y);
        };
        link(added, copy);
        parent.insertBefore(copy, before);
        const at = before && live.get(before);
        home.insertBefore(added, at && at.parentNode === home ? at : null);
        changes++;
    };

    const remove = (base: Node) => {
        const node = live.get(base) as ChildNode | undefined;
        base.parentNode!.removeChild(base);
        changes++;
        if (!node) return;
        node.remove();
        if (!isElement(node)) return;
        // what Astro sends an island whose page is swapped out: the component is torn down
        for (const island of [node, ...node.querySelectorAll('astro-island')]) if (island.nodeName === ISLAND) announce(island, 'astro:unmount');
    };

    const patch = (base: Node, to: Node) => {
        if (!isElement(base) || !isElement(to)) {
            if ((base as CharacterData).data !== (to as CharacterData).data) setText(base as CharacterData, (to as CharacterData).data);
            return;
        }
        if (base.nodeName === ISLAND) {
            const props = to.getAttribute('props');
            if (props === null || base.getAttribute('props') === props) return;
            const island = live.get(base) as Element;
            base.setAttribute('props', props);
            // `ssr` first: the renderer takes new props only from an island that carries it (astro/transitions persists props this way)
            island.setAttribute('ssr', '');
            island.setAttribute('props', props);
            changes++;
            return;
        }
        setAttributes(base, to);
        children(base, to);
    };

    const children = (base: Element, to: Element) => {
        let was = [...base.childNodes], now = [...to.childNodes];
        const same = (a: Node | undefined, b: Node | undefined) => !!a && !!b && (a.isEqualNode(b) || (SKIP.has(a.nodeName) && a.nodeName === b.nodeName));
        let head = 0, tail = 0;
        while (same(was[head], now[head])) head++;
        while (tail < Math.min(was.length, now.length) - head && same(was[was.length - 1 - tail], now[now.length - 1 - tail])) tail++;
        const end: Node | null = tail ? was[was.length - tail] : null;
        was = was.slice(head, was.length - tail);
        now = now.slice(head, now.length - tail);

        // by key first, then what is left in order, like with like
        const byKey = new Map<string, ChildNode>();
        for (const b of was) { const k = keyOf(b); if (k && !byKey.has(`${b.nodeName} ${k}`)) byKey.set(`${b.nodeName} ${k}`, b); }
        const free = new Set(was);
        const match = new Map<Node, ChildNode>();
        for (const n of now) {
            const b = byKey.get(`${n.nodeName} ${keyOf(n)}`);
            if (b && free.delete(b)) match.set(n, b);
        }
        for (const n of now) {
            if (match.has(n)) continue;
            const b = [...free].find((x) => x.nodeName === n.nodeName);
            if (b) { free.delete(b); match.set(n, b); }
        }
        for (const b of free) remove(b);

        const left = was.filter((b) => !free.has(b));
        for (const n of now) {
            const b = match.get(n);
            if (!b) { insert(base, n, left[0] ?? end); continue; }
            if (left[0] !== b) { // the server moved it
                const [node, at] = [live.get(b)!, live.get(left[0])!];
                base.insertBefore(b, left[0]);
                if (at.parentNode === node.parentNode) node.parentNode?.insertBefore(node, at);
                changes++;
            }
            left.splice(left.indexOf(b), 1);
            if (!SKIP.has(b.nodeName) && !same(b, n)) patch(b, n);
        }
    };

    patch(pair.base, next);
    return changes;
}

const scriptKey = (s: HTMLScriptElement) => s.getAttribute('src') ?? s.textContent ?? '';
const pageScripts = (doc: Document) => [...doc.querySelectorAll<HTMLScriptElement>('script[src], script[type="module"]')].map(scriptKey);

/**
 * Whether the fetched render has to be loaded as a page of its own: the game is over (LiveRefresh.astro is no longer in it),
 * or it brings a script this page never ran (the first table of its kind, or a deploy since).
 */
export function needsReload(page: Document, fetched: Document): 'over' | 'script' | null {
    if (!fetched.getElementById(LIVE_ID)) return 'over';
    const have = new Set(pageScripts(page));
    return pageScripts(fetched).every((k) => have.has(k)) ? null : 'script';
}

const SETTLE_MS = 600;

/**
 * Keeps what the reader is looking at where it is while rows come in above it. Browsers with scroll anchoring do that
 * themselves; Safari did not when this was written, and a phone reader in All Plays would slide down with every play. The
 * charts and logos above settle a moment after the change, so it holds on that long, and lets go once the reader
 * scrolls: by the input, since a slow drag moves a pixel a frame, or by a jump it did not make itself.
 */
export function keepPlace<T>(win: Window & typeof globalThis, change: () => T): T {
    if (win.CSS?.supports?.('overflow-anchor', 'auto') || win.scrollY === 0) return change();
    const el = win.document.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
    const top = () => el!.getBoundingClientRect().top;
    // an open dialog sits on the screen and scrolls itself: scrolling the page would not move it
    const was = el && !el.closest('dialog[open]') ? top() : null;
    const out = change();
    if (was === null) return out;
    const until = win.performance.now() + SETTLE_MS;
    let at = win.scrollY, theirs = false;
    const inputs = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
    const letGo = () => { theirs = true; for (const i of inputs) win.removeEventListener(i, letGo); };
    for (const i of inputs) win.addEventListener(i, letGo, { passive: true });
    const hold = () => {
        if (theirs) return;
        if (!el!.isConnected || Math.abs(win.scrollY - at) > 1) { letGo(); return; }
        const off = top() - was;
        if (Math.abs(off) >= 1) win.scrollBy({ top: off, behavior: 'instant' });
        at = win.scrollY;
        if (win.performance.now() < until) win.requestAnimationFrame(hold); else letGo();
    };
    hold();
    return out;
}

export function applyRender(doc: Document, pair: LivePair, fetched: Document): number {
    announce(doc, 'gop:refreshing');
    try {
        doc.title = fetched.title;
        return patchLive(pair, fetched.body);
    } finally {
        announce(doc, 'gop:refreshed');
    }
}

/** Calls `turn` once a minute; a hidden tab's turn waits until it is next seen, as the reload's did. Answers a stop. */
export function everyMinute(doc: Document, turn: (signal: AbortSignal) => Promise<void>, jitter = Math.random() * LIVE_JITTER_MS): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due = false, stopped = false;
    const run = async () => {
        due = false;
        const abort = new AbortController();
        const late = setTimeout(() => abort.abort(), LIVE_DEADLINE_MS);
        try { await turn(abort.signal); } catch (e) { console.warn('live refresh: this turn failed, the next one tries again', e); } finally { clearTimeout(late); }
        if (!stopped) timer = setTimeout(tick, LIVE_EVERY_MS + jitter);
    };
    const tick = () => { if (doc.visibilityState === 'visible') void run(); else due = true; };
    const seen = () => { if (due && doc.visibilityState === 'visible') void run(); };
    timer = setTimeout(tick, LIVE_EVERY_MS + jitter);
    doc.addEventListener('visibilitychange', seen);
    return () => { stopped = true; clearTimeout(timer); doc.removeEventListener('visibilitychange', seen); };
}
