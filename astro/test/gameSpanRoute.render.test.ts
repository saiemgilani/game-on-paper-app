/**
 * ACC-2026-0638: a shared `?span=q3` link opened by a public visitor is the full game, at every step. Pages once
 * forwarded the span to the processor while drawing no quarter bar, so the box scores were a quarter's with nothing
 * saying so (#211). This runs the page's own two steps, its data (routes/game.ts) and its render (GameRoute.astro), and
 * compares every request they send. The page files are not rendered whole: Astro's test container has no `Astro.cache`.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import GameRoute from '../src/components/routes/GameRoute.astro';
import { loadGameRoute } from '../src/routes/game';

const net = vi.hoisted(() => ({ sent: [] as string[], body: '', page: null as any }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: any) => {
        net.sent.push(`${init?.method ?? 'GET'} ${url} ${typeof init?.body === 'string' ? init.body : ''}`);
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/process')) return new Response(net.body, { status: 200, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify(path.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200 });
    },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: net.page, regressed: false, reason: null, fetchFailed: false }),
}));

// real /process payloads of two settled finals
const GAMES = [
    { league: 'cfb', file: 'game-401752696.json.gz', prefix: '/game' },
    { league: 'nfl', file: 'game-401873094-nfl.json.gz', prefix: '/nfl/game' },
] as const;

let container: Awaited<ReturnType<typeof AstroContainer.create>>;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); }, 60_000);

describe.each(GAMES)('$prefix/<id> with ?span=q3', ({ league, file, prefix }) => {
    const body = gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString();
    const { header } = JSON.parse(body);
    const visit = async (query: string, locals: Record<string, unknown>) => {
        Object.assign(net, { sent: [], body, page: { gameId: Number(header.id), gamepackageJSON: { header } } });
        const url = `https://gameonpaper.com${prefix}/${header.id}${query}`;
        const shared: any = { league, ...locals };
        const astro: any = { params: { id: String(header.id) }, url: new URL(url), request: new Request(url), locals: shared, response: { headers: new Headers(), status: 200 }, cache: { set: () => {} } };
        const props: any = await loadGameRoute(astro, league);
        expect(props.gameRenderable).toBe(true);
        const html = await container.renderToString(GameRoute, { props, request: new Request(url), locals: shared });
        // island ids are per render; nothing else differs between two renders of one page
        return { html: html.replace(/ uid="[^"]*"/g, ''), sent: [...net.sent].sort() };
    };

    test('a public visitor gets the full game: the same page from the same requests', async () => {
        await visit('', {}); // the Data API's /meta answer is kept in memory after the first page
        const plain = await visit('', {});
        const shared = await visit('?span=q3', {});
        // the game was processed and drawn, so the comparison is of two real pages
        expect(plain.sent.filter((r) => r.includes('/process'))).toEqual([expect.stringMatching(new RegExp(`/${league}/${header.id}/process $`))]);
        expect(plain.sent.join()).not.toContain('span=');
        expect(plain.html).toContain('All Plays');
        expect(shared.sent).toEqual(plain.sent);
        expect(shared.html === plain.html).toBe(true);
    }, 120_000);

    test('a preview viewer gets the quarter, still from the full game', async () => {
        const on = { preview: true };
        await visit('', on); // warm /meta even when this test runs in isolation
        const plain = await visit('', on);
        const quarter = await visit('?span=q3', on);
        expect(quarter.sent).toEqual(plain.sent);
        expect(quarter.html).toContain('All Plays: 3rd quarter');
        expect(plain.html).not.toContain('All Plays: 3rd quarter');
    }, 120_000);
});
