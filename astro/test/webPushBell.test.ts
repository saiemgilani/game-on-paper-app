import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';

const src = readFileSync(new URL('../src/components/game/PushFollow.astro', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const script = ts.transpile(src.split('<script>')[1].split('</script>')[0], { target: ts.ScriptTarget.ES2022 });
const markup = src.slice(src.indexOf('<button'), src.indexOf('</span>\n)}', src.indexOf('data-push-status')) + 7);
const slate = JSON.parse(readFileSync(new URL('./fixtures/nfl/scoreboard-20261129.json', import.meta.url), 'utf8'));
const game = slate.content.sbData.events[0].id;
const id = 'nfl:' + game;
const key = 'gop-push-follows';
const turn = () => new Promise(resolve => setTimeout(resolve, 0));

async function openBell(block = false) {
    const body = markup.replace('data-game={String(gameId)}', 'data-game="' + game + '"')
        .replace('data-league={league}', 'data-league="nfl"').replace('data-key={key}', 'data-key=""');
    const { window } = new JSDOM(body, { url: 'https://gameonpaper.com/nfl/game/' + game,
        runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    const subscription = { endpoint: 'local', options: { applicationServerKey: new ArrayBuffer(0) }, toJSON: () => ({}) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    Object.defineProperty(window.navigator, 'serviceWorker', { get() {
        if (block) throw new window.DOMException('blocked', 'SecurityError');
        return { register: async () => registration, ready: Promise.resolve(registration) };
    } });
    const post = vi.fn(async () => Response.json({ ok: true }));
    Object.assign(window, { matchMedia: () => ({ matches: false }), PushManager: {}, Notification: { permission: 'granted' }, fetch: post });
    window.eval(script);
    await turn();
    const bell = window.document.querySelector('button')!;
    return { window, bell, post, registration, subscription };
}

test.each(['storage', 'pageshow'])('stopping after %s uses the active subscription, even after a failed lookup', async event => {
    const { window, bell, post, registration, subscription } = await openBell();
    const active = { ...subscription, endpoint: 'replacement' };
    const lookup = vi.spyOn(registration.pushManager, 'getSubscription')
        .mockRejectedValueOnce(new Error('lookup failed')).mockResolvedValue(active);
    window.localStorage.setItem(key, JSON.stringify([id]));
    window.dispatchEvent(event === 'storage' ? new window.StorageEvent(event, { key })
        : new window.PageTransitionEvent(event, { persisted: true }));
    bell.click();
    await turn();
    expect(post).not.toHaveBeenCalled();
    expect(bell.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(key)).toBe(JSON.stringify([id]));
    bell.click();
    await turn();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        body: JSON.stringify({ action: 'unfollow', league: 'nfl', game: String(game), subscription: { endpoint: active.endpoint } }),
    }));
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    window.close();
});

test.each(['storage', 'pageshow'])('a pending follow replays %s after failure without clearing its error', async event => {
    const { window, bell, post } = await openBell();
    bell.click();
    await turn();
    bell.click();
    await turn();
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    const pending = Promise.withResolvers<Response>();
    post.mockImplementationOnce(() => pending.promise);
    bell.click();
    window.localStorage.setItem(key, JSON.stringify([id]));
    window.dispatchEvent(event === 'storage' ? new window.StorageEvent(event, { key })
        : new window.PageTransitionEvent(event, { persisted: true }));
    expect(bell.getAttribute('aria-disabled')).toBe('true');
    expect(post).toHaveBeenCalledTimes(3);
    pending.resolve(Response.json({ error: 'try again' }, { status: 503 }));
    await turn();
    expect(bell.getAttribute('aria-pressed')).toBe('true');
    expect(bell.hasAttribute('aria-disabled')).toBe(false);
    const status = window.document.querySelector('[role=status]')!;
    expect(status.textContent).toContain('try again');
    expect(bell.title).toBe(status.textContent);
    bell.click();
    await turn();
    expect(post).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
        body: JSON.stringify({ action: 'unfollow', league: 'nfl', game: String(game), subscription: { endpoint: 'local' } }),
    }));
    expect(status.textContent).toBe('');
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    window.close();
});

test('worker access denial leaves a hidden, inert bell', async () => {
    const { window, bell, post } = await openBell(true);
    expect(bell.classList.contains('d-none')).toBe(true);
    expect(post).not.toHaveBeenCalled();
    window.close();
});

test('a pending action keeps focus, ignores repeats and waits for an affirmative receipt', async () => {
    const { window, bell, post } = await openBell();
    const pending = Promise.withResolvers<Response>();
    post.mockImplementationOnce(() => pending.promise);
    bell.focus();
    bell.click();
    bell.click();
    expect(window.document.activeElement).toBe(bell);
    expect(bell.getAttribute('aria-disabled')).toBe('true');
    expect(post).toHaveBeenCalledOnce();
    pending.resolve(new Response('<html></html>'));
    await turn();
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(key)).toBeNull();
    bell.click();
    await turn();
    expect(window.localStorage.getItem(key)).toBe(JSON.stringify([id]));
    window.localStorage.removeItem(key);
    window.dispatchEvent(new window.StorageEvent('storage', { key }));
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    window.localStorage.setItem(key, JSON.stringify([id]));
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
    expect(bell.getAttribute('aria-pressed')).toBe('true');
    post.mockResolvedValueOnce(Response.json({ ok: false }));
    bell.click();
    await turn();
    const status = window.document.querySelector('[role=status]')!;
    expect(status.textContent).toContain('confirmation');
    bell.click();
    await turn();
    expect(status.textContent).toBe('');
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    window.close();
});
