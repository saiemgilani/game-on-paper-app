import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// G4, 'game-updated-stamp': the downloaded WP image's footer time (utils/chartExport.ts) follows the header line's flag.
// A real processed game (fixtures/README.md: game-401729745.json.gz) with the processor's new updatedAt set.
const GAME_ID = 401729745;
const BUILT = '2026-12-12T18:04:00Z';
const apiPayload = gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString();
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
}));

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// the WP island's exportMeta prop, as Astro serialises it ([type, value] pairs; 0 = value/object)
const exportMeta = (html: string) => {
    const tag = [...html.matchAll(/<astro-island\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes('/WinProbabilityChart.svelte"'))!;
    const meta = JSON.parse(unescape(tag.match(/\sprops="([^"]*)"/)![1])).exportMeta[1];
    return Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, (v as any[])[1]]));
};

let container: AstroContainer;
let game: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = { ...(await retrieveProcessedGame(GAME_ID, 30)), updatedAt: BUILT };
});

async function render(on: boolean) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(Page, {
        props: { id: GAME_ID, game: structuredClone(game) },
        request: new Request(`https://gameonpaper.com/game/${GAME_ID}`),
        locals: { league: 'cfb', flagOverrides: { 'game-updated-stamp': on } } as any,
    });
}

describe('game-updated-stamp and the WP image footer', () => {
    test('on: the image carries the build time', async () => {
        expect(exportMeta(await render(true)).updatedAt).toBe(BUILT);
    });
    test('off: no time, as the public image has today', async () => {
        expect(exportMeta(await render(false)).updatedAt).toBeNull();
    });
});
