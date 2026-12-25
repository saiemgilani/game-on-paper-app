// @vitest-environment jsdom
// Starred players kept on a Plus account ('starred-players-sync', ACC-2026-0509): the browser's half against a stand-in
// for /plus/api/players/<league> that keeps one list, as the route does. The route itself: test/plus.test.ts.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { initStarredPlayers, starsApi, starsKey, starsPendingKey, starsSyncedKey, starSync } from '../src/utils/starredPlayers';
import { PLUS_HINT_KEY } from '../src/utils/plusHint';

const stars = () => JSON.parse(localStorage.getItem(starsKey('nba')) ?? 'null');
const keep = (ids: string[]) => localStorage.setItem(starsKey('nba'), JSON.stringify(ids));
let account: string[] | null, fail: number | 'offline' | null, calls: string[], clock: number;
const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    expect(url).toBe(starsApi('nba'));
    calls.push(init?.method ?? 'GET');
    if (fail === 'offline') throw new TypeError('offline');
    if (fail) return Response.json({ ok: false }, { status: fail });
    if (init?.method === 'PUT') account = JSON.parse(String(init.body)).ids;
    return Response.json({ ok: true, ids: account ?? [], saved: account !== null });
};
const list = { get: () => stars() ?? [], set: keep };
const sync = (f = fetcher) => starSync('nba', localStorage, list, f, () => clock);
beforeEach(() => { localStorage.clear(); localStorage.setItem(PLUS_HINT_KEY, '1'); account = null; fail = null; calls = []; clock = 1_000_000_000; });

describe('on load', () => {
    test('a browser never signed into Plus sends nothing', async () => {
        localStorage.removeItem(PLUS_HINT_KEY); keep(['1']);
        await sync().pull(); await sync().push();
        expect(calls).toEqual([]);
        expect(localStorage.getItem(starsPendingKey('nba'))).toBeNull();
    });
    test('the first sync joins both lists, so neither browser loses a star', async () => {
        account = ['9', '2']; keep(['1', '2']);
        await sync().pull();
        expect(stars()).toEqual(['9', '2', '1']);
        expect(account).toEqual(['9', '2', '1']);
        expect(calls).toEqual(['GET', 'PUT']);
    });
    test('after that the account wins, even an emptied list, and is read at most every five minutes', async () => {
        account = ['9']; await sync().pull();
        account = [];
        await sync().pull();
        expect(stars()).toEqual(['9']);
        clock += 5 * 60_000; await sync().pull();
        expect(stars()).toEqual([]);
        expect(calls).toEqual(['GET', 'GET']);
    });
    test('an account with nothing kept takes the browser\'s list', async () => {
        localStorage.setItem(starsSyncedKey('nba'), '0'); keep(['5']);
        await sync().pull();
        expect(account).toEqual(['5']);
    });
});

describe('a star', () => {
    test('is sent; one made offline is sent on the next load and not overwritten by the account', async () => {
        await sync().pull();
        keep(['1']); await sync().push();
        expect(account).toEqual(['1']);
        fail = 'offline'; keep(['1', '2']); await sync().push();
        expect(localStorage.getItem(starsPendingKey('nba'))).toBe('1');
        fail = null; await sync().pull();
        expect([account, stars()]).toEqual([['1', '2'], ['1', '2']]);
        expect(localStorage.getItem(starsPendingKey('nba'))).toBeNull();
    });
    test('made before the first sync joins the account\'s list instead of replacing it', async () => {
        account = ['9']; keep(['1']); await sync().push();
        expect(account).toEqual(['9', '1']);
    });
    test('changed while a save is out stays unconfirmed until its own save lands', async () => {
        await sync().pull();
        const waiting: (() => void)[] = [];
        const slow = sync(async (u, i) => { await new Promise<void>((r) => waiting.push(r)); return fetcher(u, i); });
        keep(['1']); const first = slow.push();
        keep(['1', '2']); const second = slow.push();
        waiting[0](); await first;
        expect(localStorage.getItem(starsPendingKey('nba'))).toBe('1');
        waiting[1](); await second;
        expect(localStorage.getItem(starsPendingKey('nba'))).toBeNull();
        expect(account).toEqual(['1', '2']);
    });
    test('signed out: the hint goes and the stars stay; a 503 is left for the next load', async () => {
        localStorage.setItem(starsSyncedKey('nba'), String(clock)); keep(['1']);
        fail = 503; await sync().push();
        expect(localStorage.getItem(PLUS_HINT_KEY)).toBe('1');
        fail = 401; await sync().push();
        expect(localStorage.getItem(PLUS_HINT_KEY)).toBeNull();
        expect(stars()).toEqual(['1']);
        expect(localStorage.getItem(starsPendingKey('nba'))).toBe('1');
    });
});

describe('the page', () => {
    const page = (marker: string) => { document.body.innerHTML = `${marker}<button data-star="1" data-star-league="nba"><i class="bi bi-star"></i></button><button data-star="9" data-star-league="nba"><i class="bi bi-star"></i></button>`; };
    test('with the marker, the account\'s stars fill in and a tap is sent; without it nothing is asked', async () => {
        account = ['9'];
        page('<span data-star-sync></span>');
        initStarredPlayers(document, () => localStorage, fetcher);
        const pressed = (id: number) => document.querySelector(`[data-star="${id}"]`)!.getAttribute('aria-pressed');
        await vi.waitFor(() => expect(pressed(9)).toBe('true'));
        document.querySelector<HTMLButtonElement>('[data-star="1"]')!.click();
        await vi.waitFor(() => expect(account).toEqual(['9', '1']));
        calls = [];
        localStorage.removeItem(starsSyncedKey('nba'));
        page('');
        initStarredPlayers(document, () => localStorage, fetcher);
        document.querySelector<HTMLButtonElement>('[data-star="1"]')!.click();
        await Promise.resolve();
        expect(calls).toEqual([]);
    });
});
