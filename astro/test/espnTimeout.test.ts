import { afterEach, expect, test, vi } from 'vitest';
import { ESPN_STALL_RETRY_MS, ESPN_TIMEOUT_MS, retrieveGamePage, retrieveGameSummary } from '../src/resources/espn';
import { createCollector, gopStorage } from '../src/utils/telemetry';

// the 403 relay needs its URL; everything else reads the real (dummy) secrets
vi.mock('astro:env/server', async (orig) => {
    const real = await orig<typeof import('astro:env/server')>();
    return { ...real, getSecret: (k: string) => (k === 'PYTHON_HTTP_URL' ? 'http://localhost:5000' : real.getSecret(k as any)) };
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const PBP = JSON.stringify({ gamepackageJSON: {} });

/** Spy on AbortSignal.timeout, keeping the real signals, and record each (ms, signal) it hands out. */
const spyTimeouts = () => {
    const made: { ms: number; signal: AbortSignal }[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { const signal = real(ms); made.push({ ms, signal }); return signal; });
    return made;
};

test('the ESPN budget is 10 s per attempt', () => {
    expect(ESPN_TIMEOUT_MS).toBe(10_000); // the PR's promise, not just "whatever the constant says"
});

test('every ESPN attempt carries its own 10 s timeout signal, retries included', async () => {
    const made = spyTimeouts();
    const signals: (AbortSignal | null | undefined)[] = [];
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
        signals.push(init?.signal);
        return n++ === 0 ? new Response('busy', { status: 503 }) : new Response(PBP, { status: 200 });
    }));
    await retrieveGamePage(401856682).catch(() => {}); // only the request options matter here
    expect(made.map((m) => m.ms)).toEqual([10_000, 10_000]);
    expect(signals).toEqual(made.map((m) => m.signal)); // each attempt uses exactly the timeout signal made for it
    expect(signals[1]).not.toBe(signals[0]); // a retry must not inherit the first attempt's spent window
});

test('a stalled ESPN read rejects instead of hanging the render', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
    // fetch that never answers unless its signal fires, like a stalled connection
    vi.stubGlobal('fetch', vi.fn((_u: unknown, init?: RequestInit) => new Promise((_, reject) => {
        const s = init?.signal;
        if (!s) return; // no signal: hang forever, which is the bug
        if (s.aborted) reject(s.reason);
        s.addEventListener('abort', () => reject(s.reason));
    })));
    await expect(retrieveGamePage(401856682)).rejects.toMatchObject({ name: 'TimeoutError' });
});

test("the 403 relay runs under the caller's own deadline, not a fresh 10 s", async () => {
    const seen: Record<string, AbortSignal | null | undefined> = {};
    vi.stubGlobal('fetch', vi.fn(async (u: unknown, init?: RequestInit) => {
        const url = String(u);
        if (url.includes('/espn/proxy')) { seen.relay = init?.signal; return new Response('{}', { status: 200, headers: { 'X-Espn-Proxy': '1' } }); }
        seen.espn = init?.signal;
        return new Response('denied', { status: 403 });
    }));
    const caller = AbortSignal.timeout(3000);
    await retrieveGameSummary(7, 'nba', caller);
    expect(seen.espn).toBe(caller);
    expect(seen.relay).toBe(caller);
});

test('without a caller signal the relay gets its own 10 s window, and a stalled relay keeps the 403', async () => {
    const made = spyTimeouts();
    const seen: Record<string, AbortSignal | null | undefined> = {};
    vi.stubGlobal('fetch', vi.fn((u: unknown, init?: RequestInit) => {
        if (!String(u).includes('/espn/proxy')) { seen.espn = init?.signal; return Promise.resolve(new Response('denied', { status: 403 })); }
        seen.relay = init?.signal;
        // the relay stalls until its signal fires; fire it now rather than wait 10 s
        return new Promise((_, reject) => {
            const s = init?.signal;
            if (!s) return; // no signal: hang forever, which is the bug
            s.addEventListener('abort', () => reject(s.reason));
            (s as any).__fire?.();
        });
    }));
    vi.mocked(AbortSignal.timeout).mockImplementation((ms: number) => {
        const c = new AbortController();
        made.push({ ms, signal: c.signal });
        (c.signal as any).__fire = () => c.abort(new DOMException('timed out', 'TimeoutError'));
        return c.signal;
    });
    expect(await retrieveGameSummary(7, 'nfl')).toBeNull(); // the 403 stands; the summary read gives up cleanly
    expect(made.map((m) => m.ms)).toEqual([10_000, 10_000]);
    expect(seen.espn).toBe(made[0].signal);
    expect(seen.relay).toBe(made[1].signal); // a fresh window, not the spent ESPN one
});

/** fetch that stalls until its signal fires, for the first `stalls` calls, then answers `PBP`; signals fire at once */
const stallThenAnswer = (stalls: number) => {
    const made: { ms: number; signal: AbortSignal }[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
        const signal = AbortSignal.abort(new DOMException('timed out', 'TimeoutError'));
        made.push({ ms, signal });
        return signal;
    });
    let n = 0;
    const fetch = vi.fn((_u: unknown, init?: RequestInit) => {
        if (n++ >= stalls) return Promise.resolve(new Response(PBP, { status: 200 }));
        return Promise.reject(init?.signal?.reason);
    });
    vi.stubGlobal('fetch', fetch);
    return { made, fetch };
};

test('a stalled ESPN fetch is tried once more, on a shorter window (GAMEONPAPER-4)', async () => {
    const { made, fetch } = stallThenAnswer(1);
    await expect(retrieveGamePage(401856682)).resolves.toEqual({ gamepackageJSON: {} });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(made.map((m) => m.ms)).toEqual([ESPN_TIMEOUT_MS, ESPN_STALL_RETRY_MS]);
    expect(ESPN_STALL_RETRY_MS).toBe(5_000);
});

test('a second stall gives up: one retry, never a loop', async () => {
    const { fetch } = stallThenAnswer(2);
    await expect(retrieveGamePage(401856682)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetch).toHaveBeenCalledTimes(2);
});

test("a caller's own deadline is never retried past", async () => {
    stallThenAnswer(1);
    const caller = AbortSignal.abort(new DOMException('timed out', 'TimeoutError'));
    const fetch = vi.fn((_u: unknown, init?: RequestInit) => Promise.reject(init?.signal?.reason));
    vi.stubGlobal('fetch', fetch);
    expect(await retrieveGameSummary(7, 'nba', caller)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
});

test('a dropped connection (not a timeout) is not retried here', async () => {
    const fetch = vi.fn(() => Promise.reject(new TypeError('Network connection lost.')));
    vi.stubGlobal('fetch', fetch);
    await expect(retrieveGamePage(401856682)).rejects.toThrow('Network connection lost.');
    expect(fetch).toHaveBeenCalledTimes(1);
});

test('the stall retry logs its own `_retry` row, so a recovered stall reads as recovered', async () => {
    stallThenAnswer(1);
    const c = createCollector();
    await gopStorage.run(c, () => retrieveGamePage(401856682));
    const rows = c.events.map((e) => e.row as any).map((r) => [r.target, r.ok]);
    expect(rows).toEqual([['espn_pbp', false], ['espn_pbp_retry', true]]);
});

/** ESPN denies with a 403; the relay answers `relay`. Returns the status retrieveGameSummary saw. */
const viaRelay = async (relay: Response) => {
    vi.stubGlobal('fetch', vi.fn(async (u: unknown) =>
        String(u).includes('/espn/proxy') ? relay : new Response('denied', { status: 403 })));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await retrieveGameSummary(7, 'nba');
    const seen = warn.mock.calls.map((c) => String(c[0])).find((m) => m.startsWith('ESPN summary '));
    return { out, seen };
};

test.each([
    ['its own 503', new Response('{"status":"bad"}', { status: 503 })],
    ['its own 401', new Response('{"status":"bad"}', { status: 401 })],
    ['its own 400', new Response('{"status":"bad"}', { status: 400 })],
])("the relay's %s is not ESPN's answer: the caller keeps the 403", async (_n, relay) => {
    const { out, seen } = await viaRelay(relay);
    expect(out).toBeNull();
    expect(seen).toBe('ESPN summary 403 for game 7');
});

test("ESPN's own answer through the relay is returned, error statuses included", async () => {
    const ok = await viaRelay(new Response('{"header":{}}', { status: 200, headers: { 'X-Espn-Proxy': '1' } }));
    expect(ok.out).toEqual({ header: {} });
    const missing = await viaRelay(new Response('{}', { status: 404, headers: { 'X-Espn-Proxy': '1' } }));
    expect(missing.seen).toBe('ESPN summary 404 for game 7');
});
