import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, expect, test, vi } from 'vitest';
import type { AstroGlobal } from 'astro';
import AllTimePage from '../src/components/leaderboards/AllTimePage.astro';
import { loadAllTime } from '../src/routes/allTime';
import type { SdvPin } from '../src/resources/sdv';

// Reuse a captured /meta version as a clock control, independent of the passing capture.
const version = JSON.parse(readFileSync(new URL('./fixtures/sdv/meta.json', import.meta.url), 'utf8')).datasets['nfl.percentiles'];
const { nfl_passing } = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url), 'utf8'));
const read = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async orig => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => version,
    retrieveAllTimePlayerSeasons: read,
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

test.each(['held', 'lost', 'failed'])('NFL all-time freshness with a %s read', async mode => {
    const url = new URL('https://gameonpaper.com/nfl/all-time/players/passing');
    const headers = new Headers();
    read.mockReset().mockImplementation(async ({ pin }: { pin: SdvPin }) => {
        expect(pin).toEqual({ held: true, version });
        if (mode === 'lost') pin.held = false;
        return mode === 'failed' ? null : nfl_passing;
    });
    const props = await loadAllTime({
        params: { category: 'passing' }, url, locals: {}, cache: { set: vi.fn() }, response: { headers },
    } as unknown as AstroGlobal, 'nfl');
    if ('notFound' in props) throw new Error('Missing passing board');
    const html = await container.renderToString(AllTimePage, {
        props, request: new Request(url), locals: { league: 'nfl', preview: true } as App.Locals,
    });
    expect(html.includes('id="all-time-unavailable"')).toBe(mode === 'failed');
    if (mode === 'failed') expect(headers.get('Cache-Control')).toBe('no-store');
    else expect(props.rows).toEqual(nfl_passing);
    expect(html.includes(`datetime="${version}" data-freshness`)).toBe(mode === 'held');
});
