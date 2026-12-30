/**
 * CFBE-5g: with 'cfb-deserved-wins' off (an override now that it is on), the pages the flag touches render
 * byte for byte what they did before it existed. The snapshots under __snapshots__/deserved-wins-flag-off/ were cut by
 * THIS file run on the tree before the flag (origin/main 997c03a0f, the base this PR was cut
 * from), and this tree must reproduce them exactly: the three shared team boards, the NFL Net and Luck boards (their
 * header line is shared), the drive-efficiency board with its own flag on, and /glossary. Only the random
 * astro-island uid and the checkout's own path are normalized. A later, intentional change to one of these pages
 * refreshes them with `vitest -u`.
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
const normalize = (html: string) => html
    .replace(/\buid="[^"]*"/g, 'uid=""')
    .replaceAll(ROOT, '<root>')
    .replaceAll(encodeURI(ROOT), '<root>');

// 'cfb-drive-efficiency', 'cfb-defense-vs-position' and 'metric-help-above' are public, so the college renders turn them off by
// override (the drive board keeps its own flag on): the category select and every header's "?" are as they were before them.
// The drive board's three help popovers now link to their /glossary entries (the glossary reads FLAGS), refreshed for that alone.
// 'cfb-conference-ladder' is public and adds a Conferences entry to the college header: off here and on /glossary too
// 'cfb-deserved-wins' is on, so "flag off" is its override
const PUBLIC_OFF = { 'cfb-drive-efficiency': false, 'cfb-defense-vs-position': false, 'metric-help-above': false, 'cfb-conference-ladder': false, 'cfb-deserved-wins': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF };
// 'nfl-metric-help' is public and adds the "?" to the NFL boards' headers
const NFL_OFF = { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'nfl-metric-help': false };
const BOARDS: [string, string, string, any][] = [
    ['cfb', 'differential', 'net_adj_epa', { league: 'cfb', flagOverrides: PUBLIC_OFF }],
    ['cfb', 'offensive', 'adj_off_epa', { league: 'cfb', flagOverrides: PUBLIC_OFF }],
    ['cfb', 'defensive', 'adj_def_epa', { league: 'cfb', flagOverrides: PUBLIC_OFF }],
    ['cfb', 'drive-efficiency', 'fei_net', { league: 'cfb', flagOverrides: { ...PUBLIC_OFF, 'cfb-drive-efficiency': true } }],
    ['nfl', 'differential', 'net_adj_epa', { league: 'nfl', flagOverrides: NFL_OFF }],
    ['nfl', 'luck', 'luck_fumble_rec_pct_off', { league: 'nfl', flagOverrides: NFL_OFF }],
];

describe('flag off: the pages it touches are unchanged', () => {
    for (const [league, category, metric, locals] of BOARDS) {
        test(`${league} /year/2024/teams/${category}`, async () => {
            const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
            const html = await container.renderToString(Page, {
                props: { season: 2024, category, metric },
                request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/2024/teams/${category}`),
                locals,
            });
            await expect(normalize(html)).toMatchFileSnapshot(`./__snapshots__/deserved-wins-flag-off/${league}-teams-${category}.html`);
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
        await expect(normalize(html)).toMatchFileSnapshot('./__snapshots__/deserved-wins-flag-off/glossary.html');
    }, 30_000);
});
