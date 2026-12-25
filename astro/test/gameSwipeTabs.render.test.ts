import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';

// 'game-swipe-tabs' (NM-0238): a phone swipe over the 'game-phone-layout' tabs and team toggle
// (components/game/GameSwipeTabs.astro). The contract: preview; it renders only with both flags on; on, the page minus
// the component is the flag-off page byte for byte (it adds a gesture, never markup the page lays out).
// A real processed game (fixtures/README.md).
const GAME = { league: 'cfb', id: 401752696, file: 'game-401752696.json.gz' } as const;
const payload = gunzipSync(readFileSync(new URL(`./fixtures/${GAME.file}`, import.meta.url))).toString();
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/${GAME.league}/${GAME.id}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
}));

let container: AstroContainer;
let game: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME.id, 30);
});

async function render(flags: Record<string, boolean>) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const html = await container.renderToString(Page, {
        props: { id: GAME.id, game: structuredClone(game) },
        request: new Request(`https://gameonpaper.com/game/${GAME.id}`),
        locals: { league: GAME.league, flagOverrides: flags } as any,
    });
    return html.replace(/ uid="[^"]*"/g, ' uid=""'); // an island's uid is random per render
}

const SWIPE_SCRIPT = /<script type="module" src="[^"]*\/GameSwipeTabs\.astro\?[^"]*"><\/script>/;

describe('game-swipe-tabs', () => {
    test('is preview, and needs the phone layout it swipes', () => {
        expect(FLAGS['game-swipe-tabs']).toBe('preview');
        expect(FLAGS['game-phone-layout']).toBe('on');
    });

    test('off (the default for a viewer without the preview cookie): nothing of it renders', async () => {
        const html = await render({ 'game-phone-layout': true });
        expect(html).toContain('data-gp-phone');
        expect(html).not.toMatch(SWIPE_SCRIPT);
        expect(html).not.toContain('gp-swipe');
    });

    test('on without the phone layout: nothing of it renders', async () => {
        const html = await render({ 'game-phone-layout': false, 'game-swipe-tabs': true });
        expect(html).not.toContain('data-gp-phone');
        expect(html).not.toMatch(SWIPE_SCRIPT);
        expect(html).not.toContain('gp-swipe');
    });

    test('on: its style and script sit in the phone block, and the rest is the flag-off page byte for byte', async () => {
        const [on, off] = await Promise.all([
            render({ 'game-phone-layout': true, 'game-swipe-tabs': true }),
            render({ 'game-phone-layout': true, 'game-swipe-tabs': false }),
        ]);
        const dom = new JSDOM(on, { includeNodeLocations: true });
        const block = dom.window.document.querySelector('[data-gp-phone]')!;
        // the only style that names the swipe classes is the component's, and it is phone-only
        const styles = [...block.querySelectorAll(':scope > style')].filter((s) => s.textContent!.includes('gp-swipe'));
        expect(styles).toHaveLength(1);
        expect(styles[0].textContent).toMatch(/^\s*@media \(max-width: 767\.98px\)/);
        expect(on).toMatch(SWIPE_SCRIPT);
        // both surfaces it binds exist, each with the strip a swipe steps through
        expect(block.querySelector('#team-stats .gp-tabs [data-gp-tab]')).not.toBeNull();
        expect(block.querySelector('#player-stats .gp-teams [data-gp-team]')).not.toBeNull();
        const loc = dom.nodeLocation(styles[0])!;
        let start = loc.startOffset, end = loc.endOffset;
        const lineStart = on.lastIndexOf('\n', start - 1) + 1;
        if (/^[ \t]*$/.test(on.slice(lineStart, start)) && on[end] === '\n') { start = lineStart; end += 1; }
        const without = (on.slice(0, start) + on.slice(end)).replace(SWIPE_SCRIPT, '');
        expect(without).toBe(off);
    });
});
