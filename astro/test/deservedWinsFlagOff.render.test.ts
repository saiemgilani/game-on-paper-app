/**
 * CFBE-5g: with 'cfb-deserved-wins' overridden off (it is 'on' now), the pages the flag touches render
 * byte for byte what they did before it existed. The snapshots under __snapshots__/deserved-wins-flag-off/ were cut by
 * THIS file run on the tree before the flag (origin/main 997c03a0f, the base this PR was cut
 * from), and this tree must reproduce them exactly: the three shared team boards, the NFL Net and Luck boards (their
 * header line is shared), the drive-efficiency board with its own flag on, and /glossary. Only the random
 * astro-island uid and the checkout's own path are normalized. A later, intentional change to one of these pages
 * refreshes them with `vitest -u`.
 * /glossary is no longer here: it prerenders from FLAGS at build time, so with the flag 'on' it carries the entries
 * (asserted in the flag's own render test) and there is no flag-off glossary left to hold byte for byte.
 */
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

const BOARDS: [string, string, string, any][] = [
    ['cfb', 'differential', 'net_adj_epa', { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': false, 'cfb-drive-efficiency': false, 'metric-help-above': false } }],
    ['cfb', 'offensive', 'adj_off_epa', { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': false, 'cfb-drive-efficiency': false, 'metric-help-above': false } }],
    ['cfb', 'defensive', 'adj_def_epa', { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': false, 'cfb-drive-efficiency': false, 'metric-help-above': false } }],
    ['cfb', 'drive-efficiency', 'fei_net', { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': false, 'cfb-drive-efficiency': true, 'metric-help-above': false } }],
    ['nfl', 'differential', 'net_adj_epa', { league: 'nfl' }],
    ['nfl', 'luck', 'luck_fumble_rec_pct_off', { league: 'nfl' }],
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
});
