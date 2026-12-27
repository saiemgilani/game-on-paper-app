import { z } from 'astro/zod';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { memEnv, memKV, PRO_BUCKET } from './helpers/memKV';

// #335: an id purges its basketball pages too, not just /game and /nfl/game.
const ESPN_API_CACHE = memKV();
// Workers Caching's purge: unset (dev and the tests above, which observe cache.invalidate) unless a test sets it
const workersCache = vi.hoisted(() => ({ purge: undefined as undefined | ((o: { tags: string[] }) => Promise<unknown>) }));
vi.mock('cloudflare:workers', () => ({ env: new Proxy(memEnv, { get: (t, k) => (k === 'ESPN_API_CACHE' ? ESPN_API_CACHE : t[k as string]) }), cache: workersCache }));
import { GET, POST, PURGE_MAX_TAGS, PURGE_RETRY, TAG_PRESETS } from '../src/pages/admin/api/purge-game';
import { PAGE_CACHE_TAG } from '../src/utils/pageCacheTag';
import { settledKey } from '../src/resources/python';
import type { League } from '../src/utils/league';
import { queues } from './helpers/queues';

const ID = '401772944';
const LEAGUES: League[] = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'];

async function purge(query: string, fail?: string) {
    const invalidated: unknown[] = [];
    const res = await (POST as any)({
        url: new URL(`https://gameonpaper.com/admin/api/purge-game?${query}`),
        request: new Request(`https://gameonpaper.com/admin/api/purge-game?${query}`, { method: 'POST' }),
        locals: { adminAuthed: true, adminActor: 'saiem' },
        cache: { invalidate: async (o: any) => { if (fail && o.path === fail) throw new Error('cache down'); invalidated.push(o); }, set: () => {} },
    });
    return { res: res as Response, invalidated };
}

describe('purge-game ?ids=', () => {
    test("purges every league's game page, share card and spans.json", async () => {
        const { res, invalidated } = await purge(`ids=${ID}`);
        expect(res.status).toBe(200);
        for (const p of ['', '/nfl', '/nba', '/wnba', '/mbb', '/wbb']) {
            expect(invalidated).toContainEqual({ path: `${p}/game/${ID}` });
            expect(invalidated).toContainEqual({ path: `${p}/game/${ID}/card.png` });
            // 'lean-game-html' (routes/gameSpans.ts): cached with the page's policy; only cfb and nfl have the route
            if (p === '' || p === '/nfl') expect(invalidated).toContainEqual({ path: `${p}/game/${ID}/spans.json` });
            else expect(invalidated).not.toContainEqual({ path: `${p}/game/${ID}/spans.json` });
        }
    });

    test("resets every league's regression-guard mark (resources/espn.ts gamestate keys)", async () => {
        const keys = [`gamestate:${ID}`, ...LEAGUES.slice(1).map((lg) => `gamestate:${lg}:${ID}`)];
        for (const k of keys) await ESPN_API_CACHE.put(k, '{}');
        await purge(`ids=${ID}`);
        for (const k of keys) expect(await ESPN_API_CACHE.get(k)).toBeNull();
    });

    test("one league's failure still runs every other step, and reports the id as an error", async () => {
        const { res, invalidated } = await purge(`ids=${ID}`, `/game/${ID}`);
        expect((await readPurge(res)).results[ID]).toBe('error: cache down');
        expect(invalidated).toContainEqual({ path: `/wbb/game/${ID}/card.png` });
        expect(invalidated).toHaveLength(13);
    });

    // what /admin's purge form sends with "no tag" selected, and the workflow's ids-only dispatch: no tag is purged
    test.each([`tags=&ids=${ID}`, `tags=,&ids=${ID}`])('%s purges only the game, no tag', async (q) => {
        const { res, invalidated } = await purge(q);
        expect(res.status).toBe(200);
        expect(invalidated).toContainEqual({ path: `/game/${ID}` });
        expect(invalidated.filter((o: any) => 'tags' in o)).toEqual([]);
    });

    test("deletes every league's settled-final copy in R2 (#484)", async () => {
        for (const lg of LEAGUES) await PRO_BUCKET.put(settledKey(lg, ID), '{}');
        await purge(`ids=${ID}`);
        expect([...PRO_BUCKET.m.keys()]).toEqual([]);
    });
});

test('the basketball league tags are purgeable (every basketball page carries its slug)', async () => {
    const { res, invalidated } = await purge('tags=nba,wnba,mbb,wbb');
    expect(res.status).toBe(200);
    expect(invalidated).toEqual([{ tags: ['nba', 'wnba', 'mbb', 'wbb'] }]);
});

describe('purge-game ?tags=league-flip', () => {
    test('purges every cached page (the html tag), the pages cached before that tag existed, and the sitemaps', async () => {
        const { res, invalidated } = await purge('tags=league-flip');
        expect(res.status).toBe(200);
        expect(invalidated).toEqual([{ tags: [...TAG_PRESETS['league-flip']] }]);
        const tags = TAG_PRESETS['league-flip'];
        expect(tags[0]).toBe(PAGE_CACHE_TAG);
        // the year-long final game pages, and every basketball league's pages, are the copies that outlive a flip longest
        for (const t of ['game-completed', 'week-complete', 'season', 'team', 'nba', 'wnba', 'mbb', 'wbb', 'sitemap']) expect(tags).toContain(t);
        // a share card is an image, with no Header: purging it would only re-draw every card
        expect(tags).not.toContain('share-card');
        const body = await readPurge(res);
        expect(Object.keys(body.results)).toEqual(tags.map((t) => `tag:${t}`));
    });

    test('every tag in a preset is one the endpoint accepts on its own', async () => {
        for (const [name, tags] of Object.entries(TAG_PRESETS)) {
            const { res } = await purge(`tags=${tags.join(',')}`);
            expect(res.status, name).toBe(200);
        }
    });

    test('a preset combines with other tags, without repeats', async () => {
        const { invalidated } = await purge('tags=share-card,league-flip,html');
        expect(invalidated).toEqual([{ tags: ['share-card', ...TAG_PRESETS['league-flip']] }]);
    });

    test('an unknown tag still fails the whole request, and the answer names the presets', async () => {
        const { res, invalidated } = await purge('tags=league-flip,leauge-flip');
        expect(res.status).toBe(400);
        expect(invalidated).toEqual([]);
        expect(await res.json()).toMatchObject({ presets: ['league-flip'] });
    });

    test('an inherited name is an unknown tag, not a preset (a 400, not a 500)', async () => {
        for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
            const { res, invalidated } = await purge(`tags=${name}`);
            expect(res.status, name).toBe(400);
            expect(invalidated).toEqual([]);
        }
    });
});

describe('purge-game refuses a request another site started', () => {
    // the admin cookie is SameSite=Lax: a link elsewhere would carry it on a top-level GET
    const call = async (method: 'GET' | 'POST', fetchSite?: string) => {
        const invalidated: unknown[] = [];
        const headers = fetchSite ? { 'sec-fetch-site': fetchSite } : undefined;
        const url = 'https://gameonpaper.com/admin/api/purge-game?tags=league-flip';
        const res: Response = await ((method === 'GET' ? GET : POST) as any)({
            url: new URL(url), request: new Request(url, { method, headers }),
            locals: { adminAuthed: true, adminActor: 'saiem' },
            cache: { invalidate: async (o: any) => { invalidated.push(o); }, set: () => {} },
        });
        return { res, invalidated };
    };

    test.each(['GET', 'POST'] as const)('%s with Sec-Fetch-Site: cross-site is a 403 that purges nothing', async (method) => {
        const { res, invalidated } = await call(method, 'cross-site');
        expect(res.status).toBe(403);
        expect(invalidated).toEqual([]);
    });

    test.each([['the admin panel (same-origin)', 'same-origin'], ['the address bar (none)', 'none'], ['curl (no header)', undefined]])('%s still purges', async (_label, site) => {
        const { res, invalidated } = await call('GET', site);
        expect(res.status).toBe(200);
        expect(invalidated).toHaveLength(1);
    });
});

// Workers Caching's purge resolves { success: false, errors } rather than rejecting, and Astro's Cloudflare provider
// drops that result: on Workers the endpoint calls the purge itself, so a failure is reported, not read as done.
describe('purge-game on Workers: a failed purge is an error', () => {
    const calls: Array<{ tags: string[] }> = [];
    const answer = (r: unknown) => { calls.length = 0; workersCache.purge = async (o) => { calls.push(o); return r; }; };
    afterEach(() => { workersCache.purge = undefined; });

    test('a successful tag purge goes to Workers Caching, with the preset expanded', async () => {
        answer({ success: true, errors: [] });
        const { res, invalidated } = await purge('tags=league-flip');
        expect(res.status).toBe(200);
        expect((await readPurge(res)).ok).toBe(true);
        expect(calls).toEqual([{ tags: [...TAG_PRESETS['league-flip']] }]);
        expect(invalidated).toEqual([]);
    });

    test('a purge that resolves success: false marks every tag an error and ok false', async () => {
        answer({ success: false, errors: [{ code: 1101, message: 'rate limited' }] });
        const body = await readPurge((await purge('tags=league-flip')).res);
        expect(body.ok).toBe(false);
        for (const t of TAG_PRESETS['league-flip']) expect(body.results[`tag:${t}`]).toMatch(/^error: purge failed: .*rate limited/);
    });

    test("an id's paths purge as the provider's astro-path tags, in one call with the tags, and a failure marks the id", async () => {
        answer({ success: true });
        await purge(`ids=${ID}&tags=playoff`);
        expect(calls).toHaveLength(1);
        expect(calls[0].tags).toContain('playoff');
        expect(calls[0].tags).toContain(`astro-path:/game/${ID}`);
        expect(calls[0].tags).toContain(`astro-path:/wbb/game/${ID}/card.png`);
        expect(calls[0].tags).toContain(`astro-path:/game/${ID}/spans.json`);
        expect(calls[0].tags).toHaveLength(15);
        answer({ success: false, errors: [] });
        expect((await readPurge((await purge(`ids=${ID}`)).res)).results[ID]).toMatch(/^error: purge failed/);
    });
});

// Workers Caching always gets the Free tier's purge limit: 5 calls a minute, a bucket of 25, 100 tags a call.
// A call per path (12 an id then, 14 now) ran the bucket dry on the third id of a batch: error 1134 (2026-12-05).
describe('purge-game on Workers stays under the purge rate limit', () => {
    const calls: Array<{ tags: string[] }> = [];
    const ids = Array.from({ length: 30 }, (_, i) => String(401772900 + i));
    const saved = [...PURGE_RETRY.delaysMs];
    afterEach(() => { workersCache.purge = undefined; PURGE_RETRY.delaysMs = saved; vi.useRealTimers(); });
    /** answer each call from the list, then success */
    const answers = (...rs: unknown[]) => { calls.length = 0; workersCache.purge = async (o) => { calls.push(o); return rs.shift() ?? { success: true }; }; };
    const limited = { success: false, errors: [{ code: 1134, message: 'Unable to purge, rate limit reached' }] };
    const pathTags = (id: string) => ['', '/nfl', '/nba', '/wnba', '/mbb', '/wbb']
        .flatMap((p) => [`astro-path:${p}/game/${id}`, `astro-path:${p}/game/${id}/card.png`,
            ...(p === '' || p === '/nfl' ? [`astro-path:${p}/game/${id}/spans.json`] : [])]);

    test('30 ids purge in calls of at most 100 tags, every page, card and spans.json of every id included', async () => {
        answers();
        const body = await readPurge((await purge(`ids=${ids.join(',')}`)).res);
        expect(body.ok).toBe(true);
        // the purge API's own cap, not the module's constant: raising PURGE_MAX_TAGS past it must fail here
        expect(PURGE_MAX_TAGS).toBeLessThanOrEqual(100);
        expect(calls.length).toBe(Math.ceil((30 * 14) / 100));
        for (const c of calls) expect(c.tags.length).toBeLessThanOrEqual(100);
        expect(calls.flatMap((c) => c.tags).sort()).toEqual(ids.flatMap(pathTags).sort());
    });

    test('a call refused with 1134 waits 15 s before its retry, then succeeds', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        answers(limited);
        const pending = purge(`ids=${ID}`);
        await vi.advanceTimersByTimeAsync(14_999);
        expect(calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        const body = await readPurge((await pending).res);
        expect(body).toEqual({ ok: true, results: { [ID]: 'purged' } });
        expect(calls).toHaveLength(2);
        expect(calls[1]).toEqual(calls[0]);
    });

    test('the second retry waits 30 s more, and then the request gives up', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        answers(limited, limited, limited);
        const pending = purge(`ids=${ID}`);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(29_999);
        expect(calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect((await readPurge((await pending).res)).results[ID]).toMatch(/^error: purge failed: .*1134/);
        expect(calls).toHaveLength(3);
    });

    test('a call still refused after every retry fails every id it or a later call carried, and the calls left are not made', async () => {
        PURGE_RETRY.delaysMs = [0, 0];
        // 14 tags an id: the first call (ids 0-6 and part of 7) succeeds; the second is refused three times, so the bucket is dry
        answers({ success: true }, limited, limited, limited);
        const body = await readPurge((await purge(`ids=${ids.join(',')}`)).res);
        expect(body.ok).toBe(false);
        expect(calls).toHaveLength(1 + 3);
        for (const id of ids.slice(0, 7)) expect(body.results[id], id).toBe('purged');
        for (const id of ids.slice(7)) expect(body.results[id], id).toMatch(/^error: (not attempted: )?purge failed: .*1134/);
        // ids 15 on are only in the calls never made
        for (const id of ids.slice(15)) expect(body.results[id], id).toMatch(/^error: not attempted: /);
    });

    test('a failed call marks the tags it carried and leaves a later call\'s ids purged', async () => {
        // the tag goes in the first call, with ids 0-7; ids 9 onward are in later calls
        answers({ success: false, errors: [{ code: 1101, message: 'bad' }] });
        const body = await readPurge((await purge(`tags=playoff&ids=${ids.join(',')}`)).res);
        expect(body.results['tag:playoff']).toMatch(/^error: purge failed: .*bad/);
        expect(body.results[ids[0]]).toMatch(/^error: purge failed/);
        expect(body.results[ids[29]]).toBe('purged');
    });

    const purgeAs = purge;
    describe("with 'queue-purges' on", () => {
        afterEach(() => { queues.off(); });
        const purge = (q: string) => purgeAs(`${q}&queue=1`);
        test('what the limit refuses goes to the queue at once, whole, and the request says so without waiting', async () => {
            const sent = queues.on('purge');
            answers({ success: true }, limited);
            const body = await readPurge((await purge(`ids=${ids.join(',')}`)).res);
            expect(calls).toHaveLength(2); // no wait, no third call
            expect(body.ok).toBe(true);
            for (const id of ids.slice(0, 7)) expect(body.results[id], id).toBe('purged');
            for (const id of ids.slice(7)) expect(body.results[id], id).toBe('queued');
            expect([...calls[0].tags, ...sent.flatMap((s) => s.body.tags)].sort()).toEqual(ids.flatMap(pathTags).sort());
            for (const s of sent) expect(s.body.tags.length).toBeLessThanOrEqual(100);
        });
        test('a queue that takes nothing leaves the waits and the answer as they are without one', async () => {
            PURGE_RETRY.delaysMs = [0, 0];
            vi.spyOn(console, 'error').mockImplementation(() => {});
            queues.on('purge', undefined, false);
            answers(limited, limited);
            expect(await readPurge((await purge(`ids=${ID}`)).res)).toEqual({ ok: true, results: { [ID]: 'purged' } });
            answers(limited, limited, limited, limited);
            expect((await readPurge((await purge(`ids=${ID}`)).res)).results[ID]).toMatch(/^error: purge failed: .*1134/);
            vi.restoreAllMocks();
        });
        test('another failure is an error, not queued, and a caller that did not ask for the queue waits as before', async () => {
            const sent = queues.on('purge');
            answers({ success: false, errors: [{ code: 1101, message: 'bad' }] });
            expect((await readPurge((await purge(`ids=${ID}`)).res)).ok).toBe(false);
            PURGE_RETRY.delaysMs = [0, 0];
            answers(limited, limited, limited);
            const body = await readPurge((await purgeAs(`ids=${ID}`)).res); // the purge workflow: green only when cleared
            expect([body.ok, calls.length, sent]).toEqual([false, 3, []]);
        });
        test('a purge that works never touches it', async () => {
            const sent = queues.on('purge');
            answers();
            expect(await readPurge((await purge(`ids=${ID}`)).res)).toEqual({ ok: true, results: { [ID]: 'purged' } });
            expect(sent).toEqual([]);
        });
    });

    test('any other purge failure is not retried', async () => {
        PURGE_RETRY.delaysMs = [0, 0];
        answers({ success: false, errors: [{ code: 1101, message: 'bad' }] });
        expect((await readPurge((await purge(`ids=${ID}`)).res)).ok).toBe(false);
        expect(calls).toHaveLength(1);
    });

    test('a purge that throws is an error, not retried, even with an empty message', async () => {
        PURGE_RETRY.delaysMs = [0, 0];
        calls.length = 0;
        workersCache.purge = async (o) => { calls.push(o); throw new Error('binding gone'); };
        expect((await readPurge((await purge(`ids=${ID}`)).res)).results[ID]).toBe('error: binding gone');
        expect(calls).toHaveLength(1);
        workersCache.purge = async () => { throw new Error(''); };
        expect((await readPurge((await purge(`ids=${ID}`)).res)).results[ID]).toMatch(/^error: \S/);
    });

    // a page purged while its settled copy still sat in R2 could re-render from it during a later call or a retry wait
    test("every league's mark and settled copy are deleted before the first purge call", async () => {
        const marks = [`gamestate:${ID}`, ...LEAGUES.slice(1).map((lg) => `gamestate:${lg}:${ID}`)];
        for (const k of marks) await ESPN_API_CACHE.put(k, '{}');
        for (const lg of LEAGUES) await PRO_BUCKET.put(settledKey(lg, ID), '{}');
        let left: number | undefined;
        workersCache.purge = async () => {
            left = (await Promise.all(marks.map((k) => ESPN_API_CACHE.get(k)))).filter((v) => v !== null).length + PRO_BUCKET.m.size;
            return { success: true };
        };
        expect((await readPurge((await purge(`ids=${ID}`)).res)).ok).toBe(true);
        expect(left).toBe(0);
    });
});

test('/playoff is purgeable after a Best x Most Deserving data refresh (pages/playoff.astro tags it)', async () => {
    const { res, invalidated } = await purge('tags=playoff');
    expect(res.status).toBe(200);
    expect(invalidated).toEqual([{ tags: ['playoff'] }]);
});

async function readPurge(response: Response) {
    return z.looseObject({
        ok: z.boolean(),
        results: z.record(z.string(), z.string()),
    }).parse(await response.json());
}
