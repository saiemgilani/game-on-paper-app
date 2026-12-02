import { describe, expect, test, vi } from 'vitest';
import { memEnv, memKV, PRO_BUCKET } from './helpers/memKV';

// #335: an id purges its basketball pages too, not just /game and /nfl/game.
const ESPN_API_CACHE = memKV();
vi.mock('cloudflare:workers', () => ({ env: new Proxy(memEnv, { get: (t, k) => (k === 'ESPN_API_CACHE' ? ESPN_API_CACHE : t[k as string]) }) }));
import { POST, TAG_PRESETS } from '../src/pages/admin/api/purge-game';
import { PAGE_CACHE_TAG } from '../src/utils/pageCacheTag';
import { settledKey } from '../src/resources/python';
import type { League } from '../src/utils/league';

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
    test("purges every league's game page and share card", async () => {
        const { res, invalidated } = await purge(`ids=${ID}`);
        expect(res.status).toBe(200);
        for (const p of ['', '/nfl', '/nba', '/wnba', '/mbb', '/wbb']) {
            expect(invalidated).toContainEqual({ path: `${p}/game/${ID}` });
            expect(invalidated).toContainEqual({ path: `${p}/game/${ID}/card.png` });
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
        expect((await res.json()).results[ID]).toBe('error: cache down');
        expect(invalidated).toContainEqual({ path: `/wbb/game/${ID}/card.png` });
        expect(invalidated).toHaveLength(11);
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
        const body = await res.json();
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
        expect((await res.json()).presets).toEqual(['league-flip']);
    });

    test('an inherited name is an unknown tag, not a preset (a 400, not a 500)', async () => {
        for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
            const { res, invalidated } = await purge(`tags=${name}`);
            expect(res.status, name).toBe(400);
            expect(invalidated).toEqual([]);
        }
    });
});

test('/playoff is purgeable after a Best x Most Deserving data refresh (pages/playoff.astro tags it)', async () => {
    const { res, invalidated } = await purge('tags=playoff');
    expect(res.status).toBe(200);
    expect(invalidated).toEqual([{ tags: ['playoff'] }]);
});
