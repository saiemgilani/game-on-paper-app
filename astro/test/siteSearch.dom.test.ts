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
