/**
 * 'web-push': public/sw.js's push and notificationclick handlers in a fake worker scope (test/pwa.test.ts runs the
 * fetch handling the same way).
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { gameOutcome } from '../src/utils/webPush';
import { expect, test, vi } from 'vitest';

const ORIGIN = 'https://gameonpaper.com';

function worker(open: { url: string; frameType?: string; visibilityState?: string; focused?: boolean; focus: () => Promise<unknown> }[] = []) {
    const handlers: Record<string, (e: any) => void> = {};
    const shown: { title: string; options: any }[] = [];
    const opened: string[] = [];
    const self = {
        location: { origin: ORIGIN },
        addEventListener: (type: string, fn: (e: any) => void) => { handlers[type] = fn; },
        registration: { showNotification: async (title: string, options: any) => { shown.push({ title, options }); } },
        clients: {
            claim: async () => undefined,
            matchAll: vi.fn(async () => open),
            openWindow: async (url: string) => { opened.push(url); },
        },
    };
    vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'),
        { self, caches: {}, fetch: () => Promise.reject(new Error('no network')), URL, Response, Promise, Math, Error, setTimeout, console });
    const dispatch = async (type: string, event: Record<string, unknown>) => {
        const waits: Promise<unknown>[] = [];
        handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
        await Promise.all(waits);
    };
    return { shown, opened, self, dispatch };
}

const payload = (data: unknown) => ({ data: { json: () => (typeof data === 'string' ? JSON.parse(data) : data) } });

test('a push shows the final with the site icon, tagged by game', async () => {
    const w = worker();
    await w.dispatch('push', payload({ title: 'Final: Ohio State 31, Michigan 24', body: 'Tap for the box score.', url: '/game/401752900', tag: 'final-cfb-401752900' }));
    expect(w.shown).toEqual([{ title: 'Final: Ohio State 31, Michigan 24', options: {
        icon: '/assets/img/web-app-manifest-192x192.png', body: 'Tap for the box score.', data: { url: '/game/401752900' }, tag: 'final-cfb-401752900' } }]);
});

test('an empty or unreadable push still shows a notification, as browsers require', async () => {
    const w = worker();
    await w.dispatch('push', { data: null });
    await w.dispatch('push', payload('{not json'));
    await w.dispatch('push', payload({ title: 42, body: { x: 1 } }));
    await w.dispatch('push', payload('null'));
    await w.dispatch('push', payload('7'));
    expect(w.shown.map((s) => s.title)).toEqual(['Game on Paper', 'Game on Paper', 'Game on Paper', 'Game on Paper', 'Game on Paper']);
    expect(w.shown.every((s) => !('tag' in s.options) && s.options.body === undefined)).toBe(true);
});

test.each(['cfb', 'nfl'] as const)('the %s final tag wins over a conflicting open game in its payload', async league => {
    const alert = capturedFinal(league);
    const other = capturedFinal(league === 'cfb' ? 'nfl' : 'cfb');
    const correct = vi.fn(), wrong = vi.fn();
    const unrelated = { url: ORIGIN + other.url, visibilityState: 'visible', focused: true, focus: wrong };
    const notification = { close: vi.fn(), tag: alert.tag, data: { url: other.url } };
    const w = worker([unrelated, { url: ORIGIN + alert.url, visibilityState: 'hidden', focus: correct }]);
    await w.dispatch('notificationclick', { notification });
    expect(correct).toHaveBeenCalledOnce();
    expect(w.opened).toEqual([]);
    const fallback = worker([unrelated]);
    await fallback.dispatch('notificationclick', { notification });
    expect(fallback.opened).toEqual([ORIGIN + alert.url]);
    expect(wrong).not.toHaveBeenCalled();
});

test('a tap focuses a window already on the game, else opens it; never another site', async () => {
    const focus = vi.fn(async () => undefined);
    const close = vi.fn();
    const w = worker([{ url: `${ORIGIN}/game/401752900`, focus }]);
    await w.dispatch('notificationclick', { notification: { close, data: { url: '/game/401752900' } } });
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(w.opened).toEqual([]);

    await w.dispatch('notificationclick', { notification: { close, data: { url: '/nfl/game/401772900' } } });
    await w.dispatch('notificationclick', { notification: { close, data: { url: 'https://evil.example/phish' } } });
    await w.dispatch('notificationclick', { notification: { close, data: {} } });
    expect(w.opened).toEqual([`${ORIGIN}/nfl/game/401772900`, `${ORIGIN}/`, `${ORIGIN}/`]);
});

test('a final alert reuses the game tab after a closed tab without changing its section', async () => {
    const path = '/game/401752900';
    const focus = vi.fn(async () => undefined);
    const other = vi.fn(async () => undefined);
    const closed = vi.fn(async () => { throw new Error('closed'); });
    const w = worker([
        { url: ORIGIN + path + '?admin_view=1', focus: other },
        { url: ORIGIN + path + '#scoring', focus },
        { url: ORIGIN + path, focus: closed },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: path } } });
    expect(closed).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test('a follow alert naming a section ignores focused sibling and slash variants', async () => {
    const url = ORIGIN + capturedFinal('nfl').url;
    const exact = vi.fn(), other = vi.fn();
    const target = url + '#scoring';
    const w = worker([
        { url: url + '#stats', visibilityState: 'visible', focused: true, focus: other },
        { url: url + '/#scoring', visibilityState: 'visible', focus: other },
        { url: target, visibilityState: 'hidden', focus: exact },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: 'follow', data: { url: target } } });
    expect(exact).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test('a final prefers a visible game tab and never targets an embedded scoreboard', async () => {
    const url = ORIGIN + '/nfl/game/401873094';
    const nested = vi.fn(), hidden = vi.fn(), visible = vi.fn();
    const w = worker([
        { url, frameType: 'nested', visibilityState: 'visible', focus: nested },
        { url, visibilityState: 'hidden', focus: hidden },
        { url, visibilityState: 'visible', focus: visible },
    ]);
    const notification = { close: vi.fn(), tag: 'final-nfl-401873094' };
    await w.dispatch('notificationclick', { notification });
    expect(visible).toHaveBeenCalledOnce();
    expect(hidden).not.toHaveBeenCalled();
    const embedded = worker([{ url, frameType: 'nested', focus: nested }]);
    await embedded.dispatch('notificationclick', { notification });
    expect(nested).not.toHaveBeenCalled();
    expect(embedded.opened).toEqual([url]);
});

test('a visible game section wins over a hidden duplicate, but never across queries', async () => {
    const url = ORIGIN + '/nfl/game/401873094';
    const section = vi.fn(), hidden = vi.fn(), other = vi.fn();
    const w = worker([
        { url, visibilityState: 'hidden', focus: hidden },
        { url: url + '?admin_view=1#scoring', visibilityState: 'visible', focus: other },
        { url: url + '#scoring', visibilityState: 'visible', focus: section },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: 'final-nfl-401873094' } });
    expect(section).toHaveBeenCalledOnce();
    expect(hidden).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test.each(['cfb', 'nfl'] as const)('a %s final breaks a visibility and focus tie with the exact page', async league => {
    const alert = capturedFinal(league);
    const url = ORIGIN + alert.url;
    const exact = vi.fn(), other = vi.fn();
    const w = worker([
        { url: url + '#scoring', visibilityState: 'visible', focused: false, focus: other },
        { url: url + '/', visibilityState: 'visible', focused: false, focus: other },
        { url, visibilityState: 'visible', focused: false, focus: exact },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: alert.tag } });
    expect(exact).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test('a final reuses the focused game with one trailing slash and keeps its section', async () => {
    const url = ORIGIN + '/nfl/game/401873094';
    const focused = vi.fn(), other = vi.fn();
    const w = worker([
        { url: url + '/?admin_view=1', visibilityState: 'visible', focused: true, focus: other },
        { url: url + '//#stats', visibilityState: 'visible', focused: true, focus: other },
        { url: url + '/#stats', visibilityState: 'visible', focused: true, focus: focused },
        { url, visibilityState: 'visible', focus: other },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: 'final-nfl-401873094' } });
    expect(focused).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test.each(['cfb', 'nfl'] as const)('a %s final opens its game once after every matching tab closes', async league => {
    const alert = capturedFinal(league);
    const url = ORIGIN + alert.url;
    const closed = vi.fn().mockRejectedValue(new Error('closed'));
    const unrelated = vi.fn();
    const w = worker([
        { url, visibilityState: 'visible', focus: closed },
        { url: url + '/#scoring', visibilityState: 'hidden', focus: closed },
        { url: url + '?view=box', visibilityState: 'visible', focused: true, focus: unrelated },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: alert.tag, data: { url: '/' } } });
    expect(closed).toHaveBeenCalledTimes(2);
    expect(unrelated).not.toHaveBeenCalled();
    expect(w.opened).toEqual([url]);
});

test('a closed tab falls back to a new window and follow links stay on public pages', async () => {
    const url = ORIGIN + '/nfl/game/401772900';
    const w = worker([{ url, focus: async () => { throw new Error('tab closed'); } }]);
    for (const target of [url, '/nba/players/1629008', '/preview/admin', '/account', 'blob:' + ORIGIN + '/uuid']) {
        await w.dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: target } } });
    }
    expect(w.opened).toEqual([url, ORIGIN + '/nba/players/1629008', ...Array(3).fill(ORIGIN + '/')]);
});

test.each(['cfb', 'nfl'] as const)('a malformed %s final tag cannot route through its supplied game URL', async league => {
    const alert = capturedFinal(league);
    const notification = { close: vi.fn(), tag: alert.tag + '-extra', data: { url: alert.url } };
    const unrelated = vi.fn(), home = vi.fn();
    const game = { url: ORIGIN + alert.url, focus: unrelated };
    const first = worker([game]);
    await first.dispatch('notificationclick', { notification });
    expect(first.opened).toEqual([ORIGIN + '/']);
    const second = worker([game, { url: ORIGIN + '/', focus: home }]);
    await second.dispatch('notificationclick', { notification });
    expect(home).toHaveBeenCalledOnce();
    expect(second.opened).toEqual([]);
    expect(unrelated).not.toHaveBeenCalled();
});

function capturedFinal(league: 'cfb' | 'nfl') {
    const fixture = league === 'cfb' ? 'cfb/scoreboard-2026-w13.json' : 'nfl/scoreboard-20261129.json';
    const events = JSON.parse(readFileSync(new URL('./fixtures/' + fixture, import.meta.url), 'utf8')).content.sbData.events;
    const game = events.find((event: any) => event.competitions[0].status.type.completed);
    const outcome = gameOutcome(game, league, game.id);
    if (outcome.kind !== 'final') throw new Error('expected a captured final');
    return outcome.alert;
}

test.each(['cfb', 'nfl'] as const)('a %s final ignores stale focus on a hidden exact page', async league => {
    const alert = capturedFinal(league);
    const url = ORIGIN + alert.url;
    const hidden = vi.fn(), section = vi.fn();
    const w = worker([
        { url, visibilityState: 'hidden', focused: true, focus: hidden },
        { url: url + '/#scoring', visibilityState: 'visible', focused: false, focus: section },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: alert.tag } });
    expect(section).toHaveBeenCalledOnce();
    expect(hidden).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test.each(['cfb', 'nfl'] as const)('a %s final keeps the focused game section in split screen', async league => {
    const alert = capturedFinal(league);
    const exact = vi.fn(), focused = vi.fn();
    const url = ORIGIN + alert.url;
    const visible = worker([
        { url, visibilityState: 'visible', focused: false, focus: exact },
        { url: url + '#scoring', visibilityState: 'visible', focused: true, focus: focused },
    ]);
    await visible.dispatch('notificationclick', { notification: { close: vi.fn(), tag: alert.tag } });
    expect(focused).toHaveBeenCalledOnce();
    expect(exact).not.toHaveBeenCalled();
    expect(visible.opened).toEqual([]);
});

test.each(['cfb', 'nfl'] as const)('a %s final tries another visible section if its focused tab closes', async league => {
    const alert = capturedFinal(league);
    const url = ORIGIN + alert.url;
    const gone = vi.fn().mockRejectedValue(new Error('closed'));
    const section = vi.fn(), unrelated = vi.fn();
    const w = worker([
        { url, visibilityState: 'hidden', focus: unrelated },
        { url, visibilityState: 'visible', focused: true, frameType: 'nested', focus: unrelated },
        { url: url + '?view=box', visibilityState: 'visible', focused: true, focus: unrelated },
        { url: url + '/#scoring', visibilityState: 'visible', focus: section },
        { url, visibilityState: 'visible', focused: true, focus: gone },
    ]);
    await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag: alert.tag } });
    expect(gone).toHaveBeenCalledBefore(section);
    expect(section).toHaveBeenCalledOnce();
    expect(unrelated).not.toHaveBeenCalled();
    expect(w.opened).toEqual([]);
});

test.each(['cfb', 'nfl'] as const)('the %s final tag recovers its exact game even if tab discovery fails', async league => {
    const alert = capturedFinal(league);
    const w = worker();
    await w.dispatch('push', payload(alert));
    const { tag } = w.shown[0].options;
    w.self.clients.matchAll.mockRejectedValueOnce(new Error('unavailable'));
    for (const url of [undefined, '/nfl/game/401772900?admin_view=1']) {
        await w.dispatch('notificationclick', { notification: { close: vi.fn(), tag, data: { url } } });
    }
    expect(w.opened).toEqual([ORIGIN + alert.url, ORIGIN + alert.url]);
});

test('concurrent final clicks wait for their own game windows independently', async () => {
    const cfb = capturedFinal('cfb'), nfl = capturedFinal('nfl');
    const pending = Promise.withResolvers<void>();
    const first = vi.fn(() => pending.promise), second = vi.fn(async () => {});
    const w = worker([
        { url: ORIGIN + cfb.url, focus: first },
        { url: ORIGIN + nfl.url, focus: second },
    ]);
    const tap = (tag: string) => w.dispatch('notificationclick', { notification: { tag, close: vi.fn() } });
    let finished = false;
    const college = tap(cfb.tag).then(() => { finished = true; });
    await tap(nfl.tag);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(finished).toBe(false);
    pending.resolve();
    await college;
    expect(finished).toBe(true);
    expect(w.opened).toEqual([]);
});
