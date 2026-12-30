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
const fixture = (name = '2026'): PlayoffProjection =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/playoff-projection-${name}.json.gz`, import.meta.url))).toString());
let projection: PlayoffProjection | null = null;
vi.mock('../src/resources/playoff', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playoff')>()),
    retrievePlayoffProjection: async () => projection,
}));
let year = 2026;
vi.mock('../src/utils/constants', async (orig) => {
    const real = await orig<typeof import('../src/utils/constants')>();
    return { ...real, get CURRENT_YEAR() { return year; } };
});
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

    // the real 2026 inputs under the 2027 rules (playoffProjection.test.ts)
    test('from 2027 the page draws and explains 24 teams; 2026 still says 12', async () => {
        const text = async () => (await render()).replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
        const { official, ...open } = fixture('2027-rules');
        year = 2027;
        try {
            projection = open as PlayoffProjection;
            const before = await text();
            for (const said of ['Second Round', 'the 2027 rules', '19 highest-ranked teams left', 'outside the top 24', 'play no title game', 'if it plays no title game']) expect(before, said).toContain(said);
            expect(before).not.toMatch(/Notre Dame if|top 12|2026 rules/);
            expect(await render()).toContain('title="Top-eight seed"');
            projection = { ...open, official } as PlayoffProjection;
            const after = await text();
            for (const said of ["The committee's 24-team bracket", 'at home in the first two rounds']) expect(after, said).toContain(said);
        } finally { year = 2026; }
        projection = withCommittee(fixture());
        const now = await text();
        for (const said of ['the 2026 rules', 'Notre Dame if it ranks in the top 12', 'outside the top 12']) expect(now, said).toContain(said);
        expect(now).not.toMatch(/Second Round|plays? no title game/);
    });

    test('the Best and Most Deserving line keeps as many teams as the field: 12, then 24', async () => {
        const { default: Board } = await import('../src/components/BestDeservingBoard.astro');
        const { default: board } = await import('../src/static/cfb_best_deserving.json');
        const { standardize, cutAt } = await import('../src/utils/bestDeserving');
        const names = Object.fromEntries(board.teams.map((t) => [t.team_id, t.team_id]));
        for (const size of [12, 24]) {
            const fieldIds = [...cutAt(standardize(board.teams as any).z, 0.5, size).inIds];
            const html = await container.renderToString(Board as any, { props: { board, names, abbrs: names, fieldIds, fieldName: 'the bracket' } });
            expect(html).toContain(`The line keeps the ${size} teams`);
            expect(html).toContain('The line keeps exactly the bracket.');
            expect(html).toContain('the 12th-best FBS team');
        }
    });
});
