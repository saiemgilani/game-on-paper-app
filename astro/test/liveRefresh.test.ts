// ACC-2026-0495: a live football game page takes each render in place ('game-live-refresh') and holds it for the reader's
// broadcast delay ('game-broadcast-delay'). Real, offline /process payloads (fixtures/README.md) cut part-way through, so
// one render follows another as it does during a game. No network.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { HOLD_ID, HOLD_SCRIPT, skipNextHold } from '../src/basketball/broadcastDelay';
import { applyRender, everyMinute, keepPlace, LIVE_DEADLINE_MS, LIVE_EVERY_MS, LIVE_ID, needsReload, patchLive, SNAPSHOT_SCRIPT, type LivePair } from '../src/utils/liveRefresh';
import { wirePlayFilters } from '../src/utils/playFilters';
import { wireDriveFilters } from '../src/utils/driveFilters';
import { FLAGS } from '../src/utils/features';
import { selectElement } from '../src/utils/selectElement';
import { livePageAt, scoringPlays } from './helpers/liveGame';
import { loadGzJson } from './helpers/tables';

const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'game-401873094-nfl.json.gz' } as const;
type League = keyof typeof FIXTURES;
const ON = { 'game-live-refresh': true, 'game-broadcast-delay': true, 'nfl-props': false, 'game-story': false, 'game-drive-filters': true };

// whole pages rendered and parsed several times over, slow when the full suite shares the machine
vi.setConfig({ testTimeout: 60_000 });

let container: AstroContainer;
beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test'); }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterEach(() => { vi.useRealTimers(); });

const pages = new Map<string, Promise<string>>();
/** the page `at` plays into the game; null, the final */
function page(league: League, at: number | null, flags: Record<string, boolean> = ON): Promise<string> {
    const key = JSON.stringify([league, at, flags]);
    if (!pages.has(key)) pages.set(key, (async () => {
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const game = loadGzJson(FIXTURES[league]);
        return container.renderToString(GamePage, { props: { id: game.gameId, game: at === null ? { ...structuredClone(game), scoringPlays: scoringPlays(game) } : livePageAt(game, at), league }, locals: { league, preview: true, flagOverrides: flags } as unknown as App.Locals });
    })());
    return pages.get(key)!;
}

const parse = (html: string) => new JSDOM(html).window.document;
/** A browser's page: the snapshot runs where the parser reaches it, the page's other scripts are left out. */
function open(html: string) {
    const dom = new JSDOM(html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/g, (tag, body) => (body === SNAPSHOT_SCRIPT ? tag : tag.replace(/<script/, '<script data-off type="off"').replace(/ type="module"/, ' data-module'))), { runScripts: 'dangerously' });
    return { doc: dom.window.document, window: dom.window, pair: (dom.window as unknown as { gopLive: LivePair }).gopLive };
}
/** What a reader sees of a page: islands by their props alone (they render themselves), scripts and their stand-ins left out. */
function shown(doc: Document): string {
    const body = doc.body.cloneNode(true) as HTMLElement;
    for (const el of body.querySelectorAll('script, noscript')) el.remove();
    for (const el of body.querySelectorAll('astro-island')) { const props = el.getAttribute('props')!; for (const a of el.getAttributeNames()) el.removeAttribute(a); el.replaceChildren(props); }
    for (const el of body.querySelectorAll('*')) { // one order and one spacing: neither shows
        const attrs = el.getAttributeNames().sort().map((a) => [a, a === 'class' ? el.getAttribute(a)!.split(/\s+/).filter(Boolean).sort().join(' ') : el.getAttribute(a)!]);
        for (const [a] of attrs) el.removeAttribute(a);
        for (const [a, v] of attrs) el.setAttribute(a, v);
    }
    body.normalize();
    return body.innerHTML.replace(/>\s+</g, '><').trim();
}

/** `expect(a).toBe(b)` for two pages, failing on the first place they part instead of printing both */
function same(a: string, b: string) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a !== b) expect(a.slice(Math.max(0, i - 160), i + 240)).toBe(b.slice(Math.max(0, i - 160), i + 240));
}

describe('a render taken in place', () => {
    // a play later, a drive later, a quarter later
    for (const [league, turns] of [['cfb', [40, 41, 47, 80, 120]], ['nfl', [30, 31, 38, 70, 118]]] as [League, number[]][]) {
        test(`[${league}] each render leaves the page a reload would have shown`, async () => {
            const { doc, pair } = open(await page(league, turns[0]));
            same(shown(doc), shown(parse(await page(league, turns[0]))));
            for (const at of turns.slice(1)) {
                const next = parse(await page(league, at));
                expect(shown(doc)).not.toBe(shown(next));
                applyRender(doc, pair, next);
                same(shown(doc), shown(next));
                expect(doc.title).toBe(next.title);
            }
        });
    }

    test('the same render again changes nothing', async () => {
        const html = await page('cfb', 47);
        const { pair } = open(html);
        patchLive(pair, parse(html).body); // the first adds the line break after the snapshot, which it ran before
        expect(patchLive(pair, parse(html).body)).toBe(0);
    });

    test('what the reader did stays: an opened panel, a hidden row, a picked period, the rows themselves', async () => {
        const { doc, pair } = open(await page('cfb', 40));
        const panel = doc.getElementById('all-plays')!;
        const rows = [...doc.querySelectorAll<HTMLElement>('[data-plays-body="all"] > tr')];
        panel.classList.replace('hide', 'show');
        rows[4].style.display = 'none';
        const cell = rows[4].textContent;
        applyRender(doc, pair, parse(await page('cfb', 47)));
        expect(panel.isConnected && panel.classList.contains('show')).toBe(true);
        expect(rows.every((r) => r.isConnected)).toBe(true);
        expect(rows[4].style.display).toBe('none');
        expect(rows[4].textContent).toBe(cell);
        // the new plays came in above them
        const now = [...doc.querySelectorAll('[data-plays-body="all"] > tr')];
        expect(now.length).toBeGreaterThan(rows.length);
        expect(now.indexOf(rows[0])).toBe(now.length - rows.length);
    });

    test('play focus follows restored selections and recovers from an incomplete refresh', async () => {
        const { doc } = open(await page('nfl', 30));
        const win = doc.defaultView!;
        const bar = doc.querySelector<HTMLElement>('[data-play-focus="all"]')!;
        const output = bar.querySelector('[data-focus-count]')!;
        const select = selectElement(bar, 'select')!;
        const hidden = () => [...doc.querySelectorAll<HTMLElement>('[data-plays-body="all"] > tr')].filter(r => r.style.display === 'none');
        select.selectedIndex = select.options.length - 2;
        wirePlayFilters(doc);
        expect(hidden().length).toBeGreaterThan(0);
        const count = output.firstChild;
        win.dispatchEvent(new win.PageTransitionEvent('pageshow', { persisted: true }));
        expect(output.firstChild).toBe(count);
        const original = bar.dataset.index;
        bar.dataset.index = 'null';
        doc.dispatchEvent(new win.Event('gop:refreshed'));
        expect(hidden()).toHaveLength(0);
        expect(output.textContent).toContain('unavailable');
        bar.dataset.index = original;
        doc.dispatchEvent(new win.Event('gop:refreshed'));
        expect(hidden().length).toBeGreaterThan(0);
        select.value = '';
        doc.dispatchEvent(new win.Event('gop:refreshed'));
        expect(hidden()).toHaveLength(0);
        expect(output.textContent).toBe('');
        select.selectedIndex = select.options.length - 2;
        win.dispatchEvent(new win.PageTransitionEvent('pageshow', { persisted: true }));
        expect(hidden().length).toBeGreaterThan(0);
        win.close();
    });

    test('a picked player and a picked period still mean the same after new ones join the menus', async () => {
        const { doc, pair } = open(await page('nfl', 30));
        const focus = selectElement(doc, '[data-play-focus] select')!;
        const period = selectElement(doc, '#away-stats-panel [data-player-span-bar] select')!;
        const windows = () => [...period.closest('[data-player-span-bar]')!.parentElement!.querySelectorAll<HTMLElement>(':scope > [data-player-span]')];
        focus.selectedIndex = focus.options.length - 2;
        period.value = 'h1';
        for (const w of windows()) w.hidden = w.dataset.playerSpan !== 'h1';
        const [player, size, shownH1] = [focus.value, focus.options.length, windows().find((w) => !w.hidden)];
        for (const at of [31, 38, 118]) applyRender(doc, pair, parse(await page('nfl', at)));
        expect(focus.options.length).toBeGreaterThan(size);
        expect(focus.value).toBe(player);
        expect(period.value).toBe('h1');
        expect([...period.options].map((o) => o.value)).toEqual(expect.arrayContaining(['q3', 'h2']));
        expect(windows().filter((w) => !w.hidden)).toEqual([shownH1]);
        expect(shownH1!.dataset.playerSpan).toBe('h1');
    });

    test('an island keeps its element and takes the new props, marked for the renderer', async () => {
        const { doc, pair } = open(await page('nfl', 30));
        const island = doc.querySelector('#wp-section astro-island')!;
        island.removeAttribute('ssr'); // as Astro leaves it once it has mounted
        island.replaceChildren('the mounted chart');
        const next = parse(await page('nfl', 38));
        applyRender(doc, pair, next);
        expect(doc.querySelector('#wp-section astro-island')).toBe(island);
        expect(island.getAttribute('props')).toBe(next.querySelector('#wp-section astro-island')!.getAttribute('props'));
        expect(island.hasAttribute('ssr')).toBe(true);
        expect(island.textContent).toBe('the mounted chart');
    });

    test('text a script rewrote (a time in the reader’s zone) takes the new text', () => {
        const { doc, pair } = open(`<body><p>Updated <time datetime="a">1 UTC</time></p><script>${SNAPSHOT_SCRIPT}</script></body>`);
        doc.querySelector('time')!.textContent = 'one, here';
        patchLive(pair, parse('<body><p>Updated <time datetime="b">2 UTC</time></p></body>').body);
        expect(doc.querySelector('p')!.outerHTML).toBe('<p>Updated <time datetime="b">2 UTC</time></p>');
    });

    test('a sorted drives table keeps its sort, with the new drives in it', async () => {
        const { doc, pair } = open(await page('cfb', 40));
        wireDriveFilters(doc);
        const bar = doc.querySelector('[data-drive-filters]')!;
        const sort = selectElement(bar, '[data-drive-choice="sort"]')!;
        sort.value = 'epa';
        sort.dispatchEvent(new (doc.defaultView as any).Event('change', { bubbles: true }));
        const epas = () => [...doc.querySelectorAll('tr[data-drive-order]')].map((r) => Number(r.getAttribute('data-drive-epa')));
        const before = epas().length;
        // the same order again moves no row, so the keyboard focus is not taken out of one
        const moved = vi.spyOn(doc.querySelector('tr[data-drive-order]')!.parentElement!, 'appendChild');
        applyRender(doc, pair, parse(await page('cfb', 40)));
        expect(moved).not.toHaveBeenCalled();
        applyRender(doc, pair, parse(await page('cfb', 80)));
        expect(sort.value).toBe('epa');
        expect(epas().length).toBeGreaterThan(before);
        expect(epas()).toEqual(epas().toSorted((a, b) => b - a));
        // each drive's chart row still follows its own summary row
        for (const r of doc.querySelectorAll('tr[data-drive-order]')) expect(r.nextElementSibling!.querySelector('.accordion-body')!.id).toBe(r.getAttribute('href')!.slice(1));
    });
});

describe('the reader’s place, in a browser without scroll anchoring (Safari)', () => {
    /** a page whose element at the middle of the screen sits `y` down the page */
    function screen(anchors: boolean, dialog = false) {
        const el = { isConnected: true, closest: () => (dialog ? {} : null), getBoundingClientRect: () => ({ top: win.y - win.scrollY }) };
        const frames: (() => void)[] = [];
        const inputs = new Map<string, () => void>();
        const win = {
            addEventListener: (name: string, f: () => void) => { inputs.set(name, f); },
            removeEventListener: (name: string) => { inputs.delete(name); },
            y: 1400, scrollY: 1000, innerWidth: 390, innerHeight: 844, now: 0,
            CSS: { supports: () => anchors }, document: { elementFromPoint: () => el }, performance: { now: () => win.now },
            scrollBy: ({ top }: { top: number }) => { win.scrollY += top; }, requestAnimationFrame: (f: () => void) => frames.push(f),
        };
        const frame = () => { win.now += 16; frames.splice(0).forEach((f) => f()); };
        return { win, frame, inputs, keep: (change: () => void) => keepPlace(win as unknown as Window & typeof globalThis, change) };
    }
    test('rows that come in above move the scroll with them, also while the page settles', () => {
        const { win, frame, inputs, keep } = screen(false);
        keep(() => { win.y += 300; });
        expect(win.scrollY).toBe(1300);
        win.y -= 80; // a chart above redraws
        frame();
        expect(win.scrollY).toBe(1220);
        win.now += 1000;
        frame();
        win.y += 50;
        frame();
        expect(win.scrollY).toBe(1220);
        expect(inputs.size).toBe(0);
    });
    test('a slow drag, a pixel at a time, is the reader’s too', () => {
        const { win, frame, inputs, keep } = screen(false);
        keep(() => { win.y += 300; });
        inputs.get('touchmove')!();
        win.scrollY += 1;
        frame();
        expect(win.scrollY).toBe(1301);
        expect(inputs.size).toBe(0);
    });
    test('it lets go once the reader scrolls, and leaves a browser that anchors, a page at its top, or an open dialog, alone', () => {
        const { win, frame, keep } = screen(false);
        keep(() => { win.y += 300; });
        win.scrollY = 1500;
        win.y += 40;
        frame();
        expect(win.scrollY).toBe(1500);
        const anchored = screen(true);
        anchored.keep(() => { anchored.win.y += 300; });
        expect(anchored.win.scrollY).toBe(1000);
        const inDialog = screen(false, true);
        inDialog.keep(() => { inDialog.win.y += 300; });
        inDialog.frame();
        expect(inDialog.win.scrollY).toBe(1000);
        const top = screen(false);
        top.win.scrollY = 0;
        top.keep(() => { top.win.y += 300; });
        expect(top.win.scrollY).toBe(0);
    });
});

describe('when the page has to load again', () => {
    test('the final, and a script the page never ran; not another live render', async () => {
        const doc = parse(await page('nfl', 38));
        expect(needsReload(doc, parse(await page('nfl', 70)))).toBeNull();
        expect(needsReload(doc, parse(await page('nfl', null)))).toBe('over');
        const more = parse(await page('nfl', 70));
        const script = more.createElement('script');
        script.setAttribute('src', '/_astro/new.js');
        more.body.appendChild(script);
        expect(needsReload(doc, more)).toBe('script');
    });

    test('once a minute, never two at a time, a failed turn tried again, a hidden tab when it is next seen', async () => {
        vi.useFakeTimers();
        const doc = new JSDOM('').window.document;
        let seen: DocumentVisibilityState = 'visible';
        Object.defineProperty(doc, 'visibilityState', { get: () => seen });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const signals: AbortSignal[] = [];
        const turn = vi.fn((signal: AbortSignal) => { signals.push(signal); return signals.length === 2 ? new Promise<void>((_, no) => signal.addEventListener('abort', () => no(new Error('late')))) : Promise.resolve(); });
        const stop = everyMinute(doc, turn, 0);
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS);
        expect(turn).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS); // the second turn stalls until its deadline
        await vi.advanceTimersByTimeAsync(LIVE_DEADLINE_MS);
        expect(signals[1].aborted).toBe(true);
        expect(turn).toHaveBeenCalledTimes(2);
        seen = 'hidden';
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS * 5);
        expect(turn).toHaveBeenCalledTimes(2);
        seen = 'visible';
        doc.dispatchEvent(new doc.defaultView!.Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
        expect(turn).toHaveBeenCalledTimes(3);
        stop();
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS * 3);
        expect(turn).toHaveBeenCalledTimes(3);
    });
});

describe('the page and its flags', () => {
    test('both are public', () => { expect([FLAGS['game-live-refresh'], FLAGS['game-broadcast-delay']]).toEqual(['on', 'on']); });

    test('off: the reload script, and no trace of either', async () => {
        const html = await page('cfb', 47, { ...ON, 'game-live-refresh': false });
        expect(html).toContain('/assets/js/auto-update.js');
        for (const s of [LIVE_ID, 'gopLive', 'broadcast-', 'game-live-refresh']) expect(html, s).not.toContain(s);
    });

    test('on: the refresh in place of the reload; the picker and the cover only with the delay', async () => {
        const html = await page('cfb', 47, { ...ON, 'game-broadcast-delay': false });
        expect(html).not.toContain('auto-update.js');
        expect(html).toContain(`id="${LIVE_ID}"`);
        expect(html).not.toContain('broadcast-delay"');
        expect(html).not.toContain(HOLD_ID);
        const doc = parse(await page('cfb', 47));
        expect(doc.querySelector('#latest [data-broadcast-delay]')).not.toBeNull();
        // the cover hides what follows it, so everything on the page has to
        const cover = doc.getElementById(HOLD_ID)!;
        expect(cover.previousElementSibling).toBeNull();
        expect(cover.parentElement).toBe(doc.body);
        expect(cover.hasAttribute('data-live')).toBe(true);
        expect(cover.dataset.title).not.toMatch(/\d/);
    });

    test('an old final carries none of it', async () => {
        const html = await page('cfb', null);
        for (const s of [LIVE_ID, 'gopLive', HOLD_ID, 'data-broadcast-delay', 'auto-update.js']) expect(html, s).not.toContain(s);
    });

    test('the final a page waited for opens at once, and only that once', () => {
        const load = (store: Record<string, string>) => new JSDOM(`<body><div id="${HOLD_ID}" data-live data-title="A @ B" hidden><span data-left></span><button></button></div><script>${HOLD_SCRIPT}</script></body>`, {
            url: 'https://gameonpaper.com/game/1', runScripts: 'dangerously',
            beforeParse(w) { w.localStorage.setItem('gop:broadcast-delay', '30'); for (const [k, v] of Object.entries(store)) w.sessionStorage.setItem(k, v); w.setInterval = (() => 1) as unknown as typeof w.setInterval; },
        }).window;
        const store: Record<string, string> = {};
        skipNextHold(() => ({ setItem: (k, v) => { store[k] = v; } }), '/game/1');
        const held = (w: { document: Document }) => w.document.documentElement.hasAttribute('data-broadcast-hold');
        const first = load(store);
        expect(held(first)).toBe(false);
        expect(first.sessionStorage.length).toBe(0);
        expect(held(load({}))).toBe(true);
        skipNextHold(() => ({ setItem: (k, v) => { store[k] = v; } }), '/game/2');
        expect(held(load(store))).toBe(true);
    });
});
