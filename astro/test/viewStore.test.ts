// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { starSync } from '../src/utils/starredPlayers';
import { PLUS_HINT_KEY } from '../src/utils/plusHint';
import { viewStore } from '../src/utils/viewStore';

const show = (view: string | null) => { document.body.innerHTML = view === null ? '' : `<details id="preview-bar"${view ? ` data-view="${view}"` : ''}></details>`; };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

test('only a free, Plus or Pro view keeps its changes in the tab', () => {
    for (const view of ['free', 'plus', 'pro']) { show(view); expect(viewStore(document, window), view).toBe(window.sessionStorage); }
    for (const view of [null, '', 'admin']) { show(view); expect(viewStore(document, window), String(view)).toBe(window.localStorage); }
});

test('a star made in a view is never sent to the account this browser holds, then or later', async () => {
    localStorage.setItem(PLUS_HINT_KEY, '1');
    const before = JSON.stringify({ ...localStorage });
    let list: string[] = [];
    const lists = { get: () => list, set: (ids: string[]) => { list = ids; } };
    const fetcher = vi.fn(async () => new Response('off', { status: 403 }));
    show('plus');
    await starSync('nba', viewStore(document, window), lists, fetcher).push('237', true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify({ ...localStorage })).toBe(before);
    // the same star in the reader's own session is sent
    show(null);
    await starSync('nba', viewStore(document, window), lists, fetcher).push('237', true);
    expect(fetcher).toHaveBeenCalled();
});
