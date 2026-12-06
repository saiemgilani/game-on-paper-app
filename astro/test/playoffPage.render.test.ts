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

// the committee's "if the season ended today" view, as bestDeservingFlagOff.render.test.ts injects it
function withCommittee(p: PlayoffProjection): PlayoffProjection {
    return { ...p, committee: { ranking: p.field.map((s) => s.team_id), date: '2026-12-01T08:00Z',
        ranks: Object.fromEntries(p.field.map((s, i) => [s.team_id, i + 1])), field: p.field, last_out: p.last_out } };
}
// a field of the projection's teams in another order, each with made-up round odds
function announced(p: PlayoffProjection) {
    const ids = p.field.map((s) => s.team_id).reverse();
    return { field: ids.map((team_id, i) => ({ seed: i + 1, team_id, auto: false, reach: { quarterfinal: 0.6, semifinal: 0.4, final: 0.2, champion: i === 0 ? 0.42 : 0.58 / 11 } })) };
}

describe('/playoff', () => {
    test('before selection: the projection, the committee field and the contenders; no announced bracket', async () => {
        projection = withCommittee(fixture());
        const html = await render();
        expect(html).not.toContain('>The bracket<');
        expect(html).toContain('Projected seeds');
        expect(html).toContain('The committee&#39;s field');
        expect(html).toContain('>Contenders<');
        expect(html).toContain('College Football Playoff Projection');
    });

    test('selection day: the announced bracket stands alone, with title odds; the season simulation goes', async () => {
        projection = { ...withCommittee(fixture()), official: announced(fixture()) };
        const html = await render();
        expect(html).toContain('>The bracket<');
        expect(html).toContain('College Football Playoff Bracket');
        expect(html).toContain('chance to win every game and the title');
        // the committee's derived field, the season projection and its contenders table would contradict the bracket
        for (const gone of ['The committee&#39;s field', 'Projected seeds', '>Contenders<', 'Last four out', '>AQ<']) expect(html, gone).not.toContain(gone);
        // seed 1's title chance in the seeds table, with the committee's printed rank beside it
        expect(html).toContain('>Title<');
        expect(html).toContain('42%');
    });
});
