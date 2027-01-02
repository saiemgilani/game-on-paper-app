import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test, vi } from 'vitest';
import Mbb from '../src/pages/mbb/predictions.astro';
import Wbb from '../src/pages/wbb/predictions.astro';
import Nba from '../src/pages/nba/predictions.astro';
import Wnba from '../src/pages/wnba/predictions.astro';

vi.mock('../src/resources/predictions', () => ({
    readTrackerPage: async () => ({ season: 2030, records: [] }),
    readTrackerConferences: async () => new Map(),
    readTrackerSpreads: async () => null,
}));
// Exercise each page's header decisions without loading any layout resources.
vi.mock('../src/components/routes/PredictionTrackerRoute.astro', async () => {
    const { createComponent, render } = await import('astro/runtime/server/index.js');
    return { default: createComponent(() => render`<div>Test log</div>`) };
});

test.each([['mbb', Mbb], ['wbb', Wbb], ['nba', Nba], ['wnba', Wnba]] as const)(
    '%s never caches a prediction page with missing market data', async (league, page) => {
        const container = await AstroContainer.create();
        const res = await container.renderToResponse(page, {
            request: new Request('https://example.invalid/' + league + '/predictions'),
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.text()).toContain('Test log');
    },
);
