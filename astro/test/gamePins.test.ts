// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { initGamePins } from '../src/utils/gamePins';

const key = 'gop:pins:cfb:2026';
const game = (href: string) => '<a class="game-banner" href="' + href + '">' +
    '<span class="gb-abbr"><span class="gb-rank">1</span>IU</span><span class="gb-mid">Final</span>' +
    '<span class="gb-abbr">BYU</span></a>';
const local = () => window.localStorage;
const links = () => document.querySelectorAll('li a');
const first = () => document.querySelector('input')!;
beforeEach(() => {
    local().clear();
    document.body.innerHTML = '<section class="invisible" data-flag="scoreboard-pins" data-league="cfb" data-season="2026">' +
        '<details open><summary>Pin games</summary><fieldset></fieldset><button disabled></button><span data-notice></span></details><ul></ul></section>' +
        '<div class="game-compact-list">' + game('/preview/game/401858528') + game('/game/401858528') +
        game('/nfl/game/401873094') + game('//example.org/game/123') + game('/game/401866418') + '</div>';
});

test('mixed structured pins survive editing while readable games remain available', () => {
    const raw = JSON.stringify(['401858528', { game: '401866418' }]);
    local().setItem(key, raw);
    initGamePins(document, local);
    expect(first().checked).toBe(true);
    first().click();
    expect(local().getItem(key)).toBe(raw);
    expect(document.querySelector('[data-notice]')!.textContent).toContain('No pins left on this page');
    expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
});

test('Home and End stay in the visible choices without changing the search caret or pins', () => {
    document.querySelector('section')!.id = 'game-pins';
    initGamePins(document, local);
    const boxes = [...document.querySelectorAll<HTMLInputElement>('[type=checkbox]')];
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    first().focus();
    expect(press('End')).toBe(true);
    boxes[0].focus();
    expect(press('End')).toBe(false);
    expect(document.activeElement).toBe(boxes[1]);
    boxes[0].parentElement!.hidden = true;
    press('Home');
    expect(document.activeElement).toBe(boxes[1]);
    expect(local().getItem(key)).toBeNull();
});

test('outdated picker markup leaves the ordinary slate alone', () => {
    document.querySelector('[data-notice]')!.remove();
    const storage = vi.fn(local);
    initGamePins(document, storage);
    expect(storage).not.toHaveBeenCalled();
    expect(document.querySelector('[data-ready]')).toBeNull();
});

test('a matchup in either order supports keyboard review without changing pins', () => {
    const root = document.querySelector('section')!;
    root.id = 'game-pins';
    initGamePins(document, local);
    const input = root.querySelector<HTMLInputElement>('[type=search]')!;
    const boxes = [...root.querySelectorAll<HTMLInputElement>('[type=checkbox]')];
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    input.focus();
    input.value = 'BYU   IU';
    input.dispatchEvent(new Event('input'));
    const status = root.querySelector('[role=status]')!;
    expect(status.textContent).toBe('2 of 2 games');
    const initial = status.firstChild;
    document.dispatchEvent(new Event('resume'));
    expect(status.firstChild).toBe(initial);
    press('Enter');
    expect(document.activeElement).toBe(boxes[0]);
    press('ArrowDown');
    expect(document.activeElement).toBe(boxes[1]);
    press('Escape');
    expect(document.activeElement).toBe(input);
    press('Escape');
    expect(input.value).toBe('');
    press('Escape');
    expect(document.activeElement).toBe(root.querySelector('summary'));
    expect(local().getItem(key)).toBeNull();
});

test('a refused history update keeps the linked picker usable without an uncaught error', () => {
    document.querySelector('section')!.id = 'game-pins';
    window.history.replaceState({ kept: true }, '', '/?season=2026#game-pins');
    const history = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
        throw new DOMException('history temporarily unavailable', 'SecurityError');
    });
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
    window.addEventListener('error', onError);
    try {
        initGamePins(document, local);
        const picker = document.querySelector('details')!;
        picker.open = false;
        picker.dispatchEvent(new Event('toggle'));
        expect(history).toHaveBeenCalledOnce();
        expect(errors).toEqual([]);
        expect(window.history.state).toEqual({ kept: true });
        expect(window.location.search).toBe('?season=2026');
        picker.open = true;
        document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        expect(links()).toHaveLength(1);
    } finally {
        window.removeEventListener('error', onError);
        history.mockRestore();
        window.history.replaceState(null, '', '/');
    }
});

test('restores pins changed by another tab without overwriting newer stored games', () => {
    initGamePins(document, local);
    first().click();
    local().setItem(key, JSON.stringify(['401866418', '401677093']));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(Array.from(links(), a => a.getAttribute('href'))).toEqual(['/game/401866418']);
    expect(first().checked).toBe(false);
    expect(JSON.parse(local().getItem(key)!)).toEqual(['401866418', '401677093']);
});

test('a batch removal moves focus to the last surviving pin only when a pin had focus', () => {
    document.querySelector('.game-compact-list')!.insertAdjacentHTML('beforeend', game('/game/401866475'));
    const all = '["401858528","401866418","401866475"]';
    local().setItem(key, all);
    initGamePins(document, local);
    const kept = links()[1];
    (links()[2] as HTMLAnchorElement).focus();
    const sync = (value: string) => {
        local().setItem(key, value);
        window.dispatchEvent(new StorageEvent('storage', { key }));
    };
    sync('["401866418"]');
    expect(links()).toHaveLength(1);
    expect(links()[0]).toBe(kept);
    expect(document.activeElement).toBe(kept);
    const outside = document.querySelector<HTMLAnchorElement>('.game-banner')!;
    outside.focus();
    sync(all);
    sync('["401866475"]');
    expect(document.activeElement).toBe(outside);
});

test('keeps one local link per game in slate order without moving cards', () => {
    const slate = document.querySelector('.game-compact-list')!;
    const before = slate.innerHTML;
    initGamePins(document, local);
    initGamePins(document, local);
    expect(document.querySelectorAll('input')).toHaveLength(2);
    document.querySelectorAll('input')[1].click();
    first().click();
    expect(Array.from(links(), a => a.getAttribute('href'))).toEqual(['/preview/game/401858528', '/game/401866418']);
    expect(links()[0].textContent).toBe('IU at BYU · Final');
    first().click();
    expect(links()).toHaveLength(1);
    expect(slate.innerHTML).toBe(before);
});

test('restores pins, keeps concurrent weeks and leaves other leagues and seasons alone', () => {
    local().setItem(key, '["401858528",false]');
    local().setItem('gop:pins:nfl:2026', '["401873094"]');
    local().setItem('gop:pins:cfb:2025', '["401677085"]');
    initGamePins(document, local);
    expect(first().checked).toBe(true);
    local().setItem(key, '["401858528","401677093"]');
    document.querySelector('button')!.click();
    expect(links()).toHaveLength(0);
    expect(JSON.parse(local().getItem(key)!)).toEqual(['401677093']);
    expect(local().getItem(key)).toContain('401677093');
    expect(local().getItem('gop:pins:nfl:2026')).toBe('["401873094"]');
    expect(local().getItem('gop:pins:cfb:2025')).toBe('["401677085"]');
});

test.each(['denied', 'malformed', 'full'])('falls back to the page when storage is %s', failure => {
    if (failure === 'malformed') local().setItem(key, '[');
    initGamePins(document, () => {
        if (failure === 'denied') throw new Error('denied');
        return { getItem: k => local().getItem(k), setItem: () => { throw new Error('full'); } };
    });
    first().click();
    expect(links()).toHaveLength(1);
    expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
    first().click();
    expect(links()).toHaveLength(0);
});

test('resuming with an unknown stored pin format preserves the slate and leaves that record intact', () => {
    local().setItem(key, '["401866418"]');
    initGamePins(document, local);
    const unknown = '{"games":["401858528"]}';
    local().setItem(key, unknown);
    document.dispatchEvent(new Event('resume'));
    first().click();
    expect(local().getItem(key)).toBe(unknown);
    expect(links()).toHaveLength(2);
    expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
});

test('other tabs can add and remove pins without losing keyboard position', () => {
    const sync = (ids: string[]) => {
        local().setItem(key, JSON.stringify(ids));
        window.dispatchEvent(new StorageEvent('storage', { key }));
    };
    local().setItem(key, '["401866418"]');
    initGamePins(document, local);
    const kept = links()[0] as HTMLAnchorElement;
    kept.focus();
    sync(['401866418', '401858528']);
    expect(document.activeElement).toBe(kept);
    expect(links()[1]).toBe(kept);
    sync(['401858528']);
    expect(document.activeElement).toBe(links()[0]);
    sync([]);
    expect(document.activeElement).toBe(document.querySelector('summary'));
    sync(['401858528']);
    document.querySelector('button')!.focus();
    sync([]);
    expect(document.activeElement).toBe(document.querySelector('summary'));
    expect(links()).toHaveLength(0);
});

test('a read denied at lock grant preserves the prior selection and the new local edit', async () => {
    let denied = false;
    const write = vi.fn();
    const locks = { request: vi.fn(async (...args: unknown[]) => {
        await Promise.resolve();
        const grant = args.at(-1) as () => void;
        grant();
    }) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
        local().setItem(key, '["401866418"]');
        initGamePins(document, () => ({
            getItem: k => {
                if (denied) throw new Error('storage blocked');
                return local().getItem(k);
            },
            setItem: write,
        }));
        first().click();
        denied = true;
        await Promise.resolve();
        expect(links()).toHaveLength(2);
        expect(write).not.toHaveBeenCalled();
        expect(local().getItem(key)).toBe('["401866418"]');
        expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
    } finally {
        Reflect.deleteProperty(navigator, 'locks');
    }
});

test('a public page never reads pin storage', () => {
    document.querySelector('section')!.remove();
    let reads = 0;
    initGamePins(document, () => { reads++; return local(); });
    expect(reads).toBe(0);
});

test('a collapsed slate restores links without mounting checkboxes or duplicating controls', () => {
    const details = document.querySelector('details')!;
    details.open = false;
    local().setItem(key, '["401858528"]');
    initGamePins(document, local);
    expect(document.querySelector('section')!.classList.contains('invisible')).toBe(false);
    expect(links()).toHaveLength(1);
    expect(first()).toBeNull();
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    details.dispatchEvent(new Event('toggle'));
    expect(document.querySelectorAll('input')).toHaveLength(2);
    expect(first().checked).toBe(true);
});

test('a later lock rejection applies earlier edits locally even before their grant', async () => {
    const queued = Promise.withResolvers<void>();
    const locks = { request: vi.fn().mockReturnValueOnce(queued.promise).mockRejectedValueOnce(new Error('denied')) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
        initGamePins(document, local);
        first().click();
        document.querySelectorAll('input')[1].click();
        await Promise.resolve();
        expect(links()).toHaveLength(2);
        expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
        local().setItem(key, '["401677093"]');
        const grant = locks.request.mock.calls[0].at(-1);
        grant();
        expect(local().getItem(key)).toBe('["401677093"]');
        expect(links()).toHaveLength(2);
    } finally {
        queued.resolve();
        Reflect.deleteProperty(navigator, 'locks');
    }
});

test('reads the latest season inside the lock and follows changes from older tabs', async () => {
    const requests: string[] = [];
    const locks = { request: async (name: string, _options: LockOptions, write: () => void) => {
        requests.push(name);
        await Promise.resolve();
        write();
    } };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
        initGamePins(document, local);
        first().click();
        local().setItem(key, '["401866418"]'); // other owner of the lock writes first
        await Promise.resolve();
        expect(JSON.parse(local().getItem(key)!)).toEqual(['401866418', '401858528']);
        expect(links()).toHaveLength(2);
        local().setItem(key, '["401858528"]');
        window.dispatchEvent(new StorageEvent('storage', { key }));
        expect(links()).toHaveLength(1);
        document.querySelector('button')!.click();
        local().setItem(key, '["401858528","401866418","401677093"]');
        await Promise.resolve();
        expect(requests).toEqual([key, key]);
        expect(JSON.parse(local().getItem(key)!)).toEqual(['401677093']);
        expect(links()).toHaveLength(0);
        local().setItem(key, '["401866418"]');
        window.dispatchEvent(new StorageEvent('storage', { key }));
        expect(links()).toHaveLength(1);
        local().clear();
        window.dispatchEvent(new StorageEvent('storage'));
        expect(links()).toHaveLength(0);
    } finally { Reflect.deleteProperty(navigator, 'locks'); }
});

test('a stalled lock keeps edits usable locally and a late grant cannot overwrite another tab', () => {
    vi.useFakeTimers();
    const waiting: (() => void)[] = [];
    const locks = { request: (_: string, _options: LockOptions, write: () => void) => new Promise<void>(resolve => {
        waiting.push(() => { write(); resolve(); });
    }) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
        initGamePins(document, local);
        first().click();
        local().setItem(key, '["401866418"]');
        vi.advanceTimersByTime(5000);
        expect(links()).toHaveLength(2);
        expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
        first().click();
        local().setItem(key, '["401866418","401677093"]');
        for (const grant of waiting) grant();
        expect(first().checked).toBe(false);
        expect(local().getItem(key)).toBe('["401866418","401677093"]');
    } finally {
        Reflect.deleteProperty(navigator, 'locks');
        vi.useRealTimers();
    }
});

test('timing out the first pending pin releases all queued lock requests in click order', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const locks = { request: (_: string, { signal }: LockOptions) => new Promise<void>((_, reject) => {
        if (!signal) throw new Error('expected a cancellable lock request');
        signals.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason));
    }) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
        initGamePins(document, local);
        first().click();
        vi.advanceTimersByTime(1000);
        first().click();
        document.querySelectorAll('input')[1].click();
        expect(signals.map(s => s.aborted)).toEqual([false, false, false]);
        await vi.advanceTimersByTimeAsync(4000);
        expect(signals.map(s => s.aborted)).toEqual([true, true, true]);
        expect(Array.from(links(), link => link.getAttribute('href'))).toEqual(['/game/401866418']);
        expect(local().getItem(key)).toBeNull();
        expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
    } finally {
        Reflect.deleteProperty(navigator, 'locks');
        vi.useRealTimers();
    }
});

test('a failed clear does not persist a partial update', () => {
    const both = '["401858528","401866418"]';
    local().setItem(key, both);
    let attempts = 0;
    initGamePins(document, () => ({
        getItem: k => local().getItem(k),
        setItem: () => { attempts++; throw new Error('quota'); },
    }));
    document.querySelector('button')!.click();
    expect(attempts).toBe(1);
    expect(local().getItem(key)).toBe(both);
    expect(links()).toHaveLength(0);
    expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
});

test('removing a focused off-team pin from another tab returns focus to search', () => {
    const root = document.querySelector('section')!;
    root.id = 'game-pins';
    const mine = document.createElement('button');
    mine.dataset.myTeamsView = 'mine';
    mine.setAttribute('aria-pressed', 'true');
    document.body.appendChild(mine);
    document.querySelector<HTMLElement>('.game-banner')!.hidden = true;
    local().setItem(key, '["401858528"]');
    initGamePins(document, local);
    const pin = root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    pin.focus();
    expect(pin.closest('label')!.hidden).toBe(false);
    local().removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key }));
    expect(pin.closest('label')!.hidden).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('input[type="search"]'));
    expect(root.querySelector('[role="status"]')!.textContent).toContain('1 of 2 games');
    expect(mine.getAttribute('aria-pressed')).toBe('true');
});

test('a link to Pin games opens the picker once and the team filter never drops pins', () => {
    const root = document.querySelector('section')!;
    root.id = 'game-pins';
    const picker = document.querySelector('details')!;
    picker.open = false;
    window.history.replaceState(null, '', '#game-pins');
    try {
        initGamePins(document, local);
        expect(picker.open).toBe(true);
        const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
        const check = root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        check.click();
        search.value = 'absent';
        search.dispatchEvent(new Event('input'));
        expect(root.querySelectorAll('label:not([hidden])')).toHaveLength(0);
        expect(root.querySelector('[role="status"]')?.textContent).toBe('0 of 2 games');
        expect(links()).toHaveLength(1);
        search.value = 'byu';
        search.dispatchEvent(new Event('input'));
        expect(root.querySelectorAll('label:not([hidden])')).toHaveLength(2);
        expect(check.checked).toBe(true);
        window.history.replaceState({ kept: true }, '', '/nfl?season=2025#game-pins');
        picker.open = false;
        picker.dispatchEvent(new Event('toggle'));
        expect(window.location.hash).toBe('');
        expect(window.location.pathname + window.location.search).toBe('/nfl?season=2025');
        expect(window.history.state).toEqual({ kept: true });
        window.history.replaceState(null, '', '#game-pins');
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        expect(picker.open).toBe(true);
        expect(root.querySelectorAll('input[type="search"]')).toHaveLength(1);
    } finally {
        window.history.replaceState(null, '', '/');
    }
});

test('a collapsed picker waits for the latest cross-tab selection before mounting controls', () => {
    const details = document.querySelector('details')!;
    details.open = false;
    initGamePins(document, local);
    for (const id of ['401858528', '401866418']) {
        local().setItem(key, JSON.stringify([id]));
        window.dispatchEvent(new StorageEvent('storage', { key }));
        expect(first()).toBeNull();
        expect(links()[0].getAttribute('href')).toContain(id);
    }
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    expect(Array.from(document.querySelectorAll('input'), box => box.checked)).toEqual([false, true]);
});
