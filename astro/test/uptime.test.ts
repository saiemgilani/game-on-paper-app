import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextUptime, runUptimeProbe, UPTIME_KEY } from '../src/resources/uptime';

describe('nextUptime (the API probe, resources/uptime.ts)', () => {
    it('stays quiet while up, and writes nothing', () => {
        expect(nextUptime(null, true, 0)).toEqual({ state: { down: false, fails: 0 }, alert: null, write: false });
    });
    it('one failed probe is not a page; the second in a row is', () => {
        const one = nextUptime(null, false, 1);
        expect(one).toEqual({ state: { down: false, fails: 1, since: 1 }, alert: null, write: true });
        // `since` stays at the first failure, so the outage length counts from there
        expect(nextUptime(one.state, false, 2)).toEqual({ state: { down: true, fails: 2, since: 1 }, alert: 'down', write: true });
    });
    it('a pass after one failure clears it without an alert', () => {
        expect(nextUptime({ down: false, fails: 1 }, true, 3)).toEqual({ state: { down: false, fails: 0 }, alert: null, write: true });
    });
    it('alerts once while down, then once when back', () => {
        const down = { down: true, fails: 2, since: 2 };
        expect(nextUptime(down, false, 3)).toEqual({ state: down, alert: null, write: false });
        expect(nextUptime(down, true, 4)).toEqual({ state: { down: false, fails: 0 }, alert: 'up', write: true });
    });
});

describe('runUptimeProbe (fake KV, stubbed fetch)', () => {
    const HOOK = 'https://discord.com/api/webhooks/123456789012345678/' + 'h'.repeat(60);
    function harness(discordOk: boolean) {
        const store = new Map<string, string>();
        const sw = { apiOk: false, putFails: false };
        const kv = {
            get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : null),
            put: async (k: string, v: string) => { if (sw.putFails) throw new Error('kv down'); store.set(k, v); },
        };
        const posts: string[] = [];
        const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
            if (url === HOOK) { posts.push(String(init?.body)); return new Response(null, { status: discordOk ? 204 : 500 }); }
            return sw.apiOk ? new Response('ok') : new Response('down', { status: 503 });
        });
        vi.stubGlobal('fetch', fetchStub);
        const env = { PYTHON_HTTP_URL: 'https://api.example.test', GOP_ADMIN: kv, DISCORD_ALERT_WEBHOOK_URL: HOOK } as any;
        return { env, store, posts, sw };
    }
    afterEach(() => vi.unstubAllGlobals());

    it('pages once on the second failed probe and saves the down state', async () => {
        const { env, store, posts } = harness(true);
        await runUptimeProbe(env);
        expect(posts).toHaveLength(0);
        await runUptimeProbe(env);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toContain('is DOWN');
        expect(JSON.parse(store.get(UPTIME_KEY)!).down).toBe(true);
        await runUptimeProbe(env);
        expect(posts).toHaveLength(1);
    });

    it('a failed Discord post keeps the old state, so the next probe pages again', async () => {
        const { env, store, posts } = harness(false);
        await runUptimeProbe(env);
        await runUptimeProbe(env);
        await runUptimeProbe(env);
        expect(posts).toHaveLength(2);
        expect(JSON.parse(store.get(UPTIME_KEY)!).down).toBe(false);
    });

    it('a failed recovery write announces nothing, so the next outage still pages', async () => {
        const { env, store, posts, sw } = harness(true);
        store.set(UPTIME_KEY, JSON.stringify({ down: true, fails: 2, since: 0 }));
        sw.apiOk = true;
        sw.putFails = true;
        await runUptimeProbe(env);
        expect(posts).toHaveLength(0); // no "back up" while the stored state still says down
        sw.putFails = false;
        await runUptimeProbe(env);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toContain('back up');
        sw.apiOk = false;
        await runUptimeProbe(env);
        await runUptimeProbe(env);
        expect(posts).toHaveLength(2);
        expect(posts[1]).toContain('is DOWN');
    });
});
