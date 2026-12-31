// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, test, vi } from 'vitest';
import SiteSearch from '../src/components/search/SiteSearch.svelte';
import capture from './fixtures/search-alab-cfb.json';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

function start() {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn((_url: string, _init: RequestInit) => pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(SiteSearch, { target });
    flushSync();
    const input = target.querySelector('input')!;
    input.focus();
    input.value = 'alab';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const answer = async () => {
        pending.resolve(Response.json(capture.map(row => ({ ...row, href: row.path }))));
        await vi.advanceTimersByTimeAsync(160);
        await tick();
    };
    const key = (key: string, shiftKey = false) => input.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    return { input, app, key, fetcher, answer };
}

test('Escape dismisses the list even before the server responds', async () => {
    const { input, key, answer, app } = start();
    try {
        expect(key('Escape')).toBe(false);
        await answer();
        expect(input.getAttribute('aria-expanded')).toBe('false');
        expect(input.value).toBe('alab');
    } finally { await unmount(app); }
});

test('returning to the field clears the old selection and respects modified arrow keys', async () => {
    const { input, key, answer, app } = start();
    try {
        await answer();
        // jsdom has no layout. The active option should still request scrolling.
        const scroll = vi.fn();
        document.querySelector<HTMLElement>('#site-search-option-0')!.scrollIntoView = scroll;
        expect(key('ArrowDown', true)).toBe(true);
        expect(key('ArrowDown')).toBe(false);
        await tick();
        expect(input.getAttribute('aria-activedescendant')).toBe('site-search-option-0');
        expect(scroll).toHaveBeenCalledOnce();
        input.blur();
        input.focus();
        await tick();
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    } finally { await unmount(app); }
});

test.each([0, 160])('unmount clears pending work after %ims', async ms => {
    const { fetcher, app } = start();
    await vi.advanceTimersByTimeAsync(ms);
    await unmount(app);
    await vi.advanceTimersByTimeAsync(200);
    if (ms) expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
    else expect(fetcher).not.toHaveBeenCalled();
});

test('Ctrl+K does not escape an active ARIA modal', async () => {
    const { app } = start();
    try {
        const root = document.body.appendChild(document.createElement('div'));
        root.className = 'task-ready';
        root.innerHTML = '<div id="task-navigation"></div><div role="dialog" aria-modal="true"><button>Close</button></div>';
        const button = root.querySelector('button')!;
        button.focus();
        expect(button.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))).toBe(true);
        expect(document.activeElement).toBe(button);
    } finally { await unmount(app); }
});

test("a slow page list holds up no team, and its pages join the answer when it lands", async () => {
    vi.useFakeTimers();
    const lists: ((r: Response) => void)[] = [];
    const fetcher = vi.fn(async (url: string) => url === '/pages' ? new Promise<Response>((r) => lists.push(r))
        : Response.json(url.includes('q=tv') ? [{ type: 'team', href: '/team/61', label: 'TV Tech' }] : [], { headers: { 'X-GOP-Search': 'ok' } }));
    vi.stubGlobal('fetch', fetcher);
    const header = document.body.appendChild(document.createElement('header'));
    header.innerHTML = '<ul><li data-flag="site-menu"><a href="/pages">All pages</a></li></ul>';
    const target = header.appendChild(document.createElement('div'));
    const app = mount(SiteSearch, { target });
    flushSync();
    const input = target.querySelector('input')!;
    const shown = () => [...target.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('href') ?? o.querySelector('a')?.getAttribute('href'));
    const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); await tick(); };
    const type = async (q: string) => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); await settle(200); };
    const list = () => new Response('<main id="all-pages"><section><h2>Scores</h2><ul><li><a href="/tv">TV schedule</a></li></ul></section></main>');
    HTMLElement.prototype.scrollIntoView ??= () => {}; // jsdom has none
    try {
        input.focus();
        await type('tv');
        expect(shown()).toEqual(['/team/61']);
        // the first read fails; the next search asks again, answers without it, and takes its pages when it lands
        lists[0](new Response('', { status: 500 }));
        await settle();
        expect(shown()).toEqual(['/team/61']);
        await type('tv ');
        expect(shown()).toEqual(['/team/61']);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        await settle();
        const picked = () => target.querySelector('[aria-selected="true"]')?.textContent;
        expect(picked()).toContain('TV Tech');
        lists.at(-1)!(list());
        await settle();
        expect(shown()).toEqual(['/tv', '/team/61']);
        expect(picked()).toContain('TV Tech');
    } finally { await unmount(app); }
});

test("with the regrouped menu the search finds the league's pages, asked for once", async () => {
    vi.useFakeTimers();
    const list = `<main id="all-pages"><section><h2>Season</h2><ul>
        <li><a href="/stadiums">Travel: Stadiums</a></li><li><a href="/territory">Travel: Territory</a></li></ul></section>
        <section><h2>Scores</h2><ul><li><a href="/tv">TV schedule</a></li><li><a href="/scoreboard">Scoreboard</a></li></ul></section>
        <section><h2>Every year</h2><ul><li><a href="/year/2025/teams">2025</a></li></ul></section></main>`;
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) => url === '/pages'
        ? new Response(list) : Response.json([], { headers: { 'X-GOP-Search': 'ok' } }));
    vi.stubGlobal('fetch', fetcher);
    const header = document.body.appendChild(document.createElement('header'));
    header.innerHTML = '<ul><li data-flag="site-menu"><a href="/pages">All pages</a></li></ul>';
    const target = header.appendChild(document.createElement('div'));
    const app = mount(SiteSearch, { target });
    flushSync();
    const input = target.querySelector('input')!;
    expect(input.placeholder).toBe('Teams, players, pages');
    const ask = async (q: string) => {
        input.value = q;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(200);
        await tick();
        return [...target.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('href') ?? o.querySelector('a')?.getAttribute('href'));
    };
    try {
        input.focus();
        expect(await ask('stadiums')).toEqual(['/stadiums']);
        expect(target.textContent).toContain('Pages');
        expect(target.textContent).toContain('CFB · Season');
        expect(await ask('tv')).toEqual(['/tv']);
        expect(await ask('travel')).toEqual(['/stadiums', '/territory']);
        expect(await ask('zzz')).toEqual([]);
        expect(fetcher.mock.calls.filter(([url]) => url === '/pages')).toHaveLength(1);
    } finally { await unmount(app); }
});
