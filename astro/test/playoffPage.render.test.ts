import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { FetchState } from 'astro/fetch';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import type { PlayoffProjection } from '../src/resources/playoff';

// /playoff on selection day: the announced bracket leads, the committee's "if the season ended today" field goes, and
// the season projection follows as the pre-selection view. A real 2026 projection (fixtures/playoff-projection-2026.json.gz).
const fixture = (): PlayoffProjection =>
    JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-projection-2026.json.gz', import.meta.url))).toString());
let projection: PlayoffProjection | null = null;
vi.mock('../src/resources/playoff', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playoff')>()),
    retrievePlayoffProjection: async () => projection,
}));
import Page from '../src/pages/playoff.astro';

let container: AstroContainer;
// the container registers no cache provider, so the page's Astro.cache.set() would throw: hand it a no-op one
// (as bestDeservingFlagOff.render.test.ts does)
const states = Object.getPrototypeOf(FetchState.prototype);
const define = states.defineProviderGetters;
afterAll(() => { states.defineProviderGetters = define; });
beforeAll(async () => {
    states.defineProviderGetters = function (this: unknown, target: object) {
        define.call(this, target);
        if (!('cache' in target)) Object.defineProperty(target, 'cache', { value: { set: () => {} }, enumerable: true, configurable: true });
    };
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
const render = () => container.renderToString(Page, { request: new Request('https://gameonpaper.com/playoff'), locals: {} as App.Locals });

// a field of the projection's teams in another order, each with made-up round odds
function announced(p: PlayoffProjection) {
    const ids = p.field.map((s) => s.team_id).reverse();
    return { field: ids.map((team_id, i) => ({ seed: i + 1, team_id, auto: i === 0, reach: { quarterfinal: 0.6, semifinal: 0.4, final: 0.2, champion: i === 0 ? 0.42 : 0.58 / 11 } })) };
}

describe('/playoff', () => {
    test('before selection: the projection, then the committee field; no announced bracket', async () => {
        projection = fixture();
        const html = await render();
        expect(html).not.toContain('>The bracket<');
        expect(html).not.toContain('Our projection before selection');
        expect(html).toContain('Projected seeds');
        if (projection.committee) expect(html).toContain("The committee&#39;s field");
    });

    test('selection day: the announced bracket leads with title odds, the committee view goes, the projection follows', async () => {
        projection = { ...fixture(), official: announced(fixture()) };
        const html = await render();
        const bracket = html.indexOf('>The bracket<');
        const before = html.indexOf('Our projection before selection');
        expect(bracket).toBeGreaterThan(-1);
        expect(before).toBeGreaterThan(bracket);
        expect(html).not.toContain("The committee&#39;s field");
        // its seeds table prints the Title column with seed 1's title chance, and no last-four-out table
        const officialPart = html.slice(bracket, before);
        expect(officialPart).toContain('>Title<');
        expect(officialPart).toContain('42%');
        expect(officialPart).not.toContain('Last four out');
        expect(officialPart).toContain('12-team bracket');
        expect(html).toContain("chance to win every game and the title");
    });
});
