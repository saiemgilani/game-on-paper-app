/**
 * TFD-2g: with 'cfb-defense-vs-position' off (overridden off, since the flag is public), the pages the flag touches
 * render byte for byte what they did before it existed. The snapshots under
 * __snapshots__/defense-vs-position-flag-off/ were cut by THIS file run on the tree before the flag (PR #550's head,
 * 79744b7f4, every preview flag off; origin/main 997c03a0f's src reproduces them unchanged), and this tree must
 * reproduce them exactly. Only the random astro-island uid and
 * the checkout's own path are normalised. A later, intentional change to one of these pages refreshes them with
 * `vitest -u`.
 */
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadJson } from './helpers/tables';

const cfb = loadJson('cfb-summaries-2024.json');

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => cfb.team_summaries,
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const normalise = (html: string) => html
    .replace(/\buid="[^"]*"/g, 'uid=""')
    .replaceAll(ROOT, '<root>')
    .replaceAll(encodeURI(ROOT), '<root>');

const BOARDS: Record<string, string> = { differential: 'net_adj_epa', offensive: 'adj_off_epa', defensive: 'adj_def_epa' };
// 'cfb-drive-efficiency', 'cfb-defense-vs-position' and 'metric-help-above' are public, so the public render turns them off by
// override: the boards' category select and every header's "?" are as they were before them. 'cfb-conference-ladder' is public
// and adds a Conferences entry to the college header, so it is off here and on /glossary too
// 'cfb-deserved-wins' is on too and adds a Deserved Wins option to the college category select: off here
const PUBLIC_OFF = { league: 'cfb', flagOverrides: { 'cfb-drive-efficiency': false, 'cfb-defense-vs-position': false, 'metric-help-above': false, 'cfb-conference-ladder': false, 'cfb-deserved-wins': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } } as any;

describe('flag off: the pages it touches are unchanged', () => {
    for (const [category, metric] of Object.entries(BOARDS)) {
        test(`/year/2024/teams/${category}`, async () => {
            const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
            const html = await container.renderToString(Page, {
                props: { season: 2024, category, metric },
                request: new Request(`https://gameonpaper.com/year/2024/teams/${category}`),
                locals: PUBLIC_OFF,
            });
            await expect(normalise(html)).toMatchFileSnapshot(`./__snapshots__/defense-vs-position-flag-off/teams-${category}.html`);
        }, 30_000);
    }

    test('/glossary', async () => {
        const { default: Page } = await import('../src/pages/glossary.astro');
        // the prerendered glossary reads FLAGS, not per-request overrides: set the promoted glossary flags back to
        // 'preview' for this render, so it is the flag-off glossary (the on state is in their own render tests)
        const { FLAGS } = await import('../src/utils/features');
        const PROMOTED = ['cfb-drive-efficiency', 'cfb-defense-vs-position', 'glossary-filter', 'target-tree', 'cfb-deserved-wins', 'cfb-fourth-downs', 'champions'] as const;
        const was = PROMOTED.map((f) => FLAGS[f]);
        PROMOTED.forEach((f) => { FLAGS[f] = 'preview'; });
        const html = await (async () => { try { return await container.renderToString(Page, { request: new Request('https://gameonpaper.com/glossary/'), locals: { league: 'cfb', flagOverrides: { 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } } as any }); } finally { PROMOTED.forEach((f, i) => { FLAGS[f] = was[i]; }); } })();
        await expect(normalise(html)).toMatchFileSnapshot('./__snapshots__/defense-vs-position-flag-off/glossary.html');
    }, 30_000);
});
