import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// 'cfb-rating-trajectory' off: the team-season page is byte for byte main's and makes no ratings_weekly read (the Ratings panel, 'cfb-ratings-shelf', reads it too, so it is off here).
// The snapshots under __rating_trajectory_byte_identity__/ were written by main's code (4c1a33411), before this change, and
// refreshed only for the Profile radar's CLS slot (SeasonTeamRoute.astro's season-radar-cq / season-radar-slot wrapper).
// All three were refreshed for the leaders card's team logo, width="50px" -> width="50" height="50" (TeamPlayerCard.astro,
// which reserves its images' size), the only byte difference.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const reads: unknown[][] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async (...a: unknown[]) => { reads.push(a); return []; },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Alabama', name: 'Crimson Tide', abbreviation: 'ALA', color: '9e1b32', alternateColor: 'ffffff' }),
}));

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

describe('flag off: the team-season page is byte for byte main\'s', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    // 'cfb-conference-ladder' is public and adds a Conferences entry to the college header, so main's page turns it off by override (both cfb cases)
    const cases: [string, string, string, App.Locals][] = [
        // a public viewer: every 'preview' flag off. 'cfb-rating-trajectory' and 'cfb-projected-schedule' are public, so the
        // public render turns them off by override (main's page had neither panel)
        ['cfb-public', '../src/pages/year/[year]/team/[id].astro', 'https://gameonpaper.com/year/2026/team/333', { flagOverrides: { 'cfb-rating-trajectory': false, 'cfb-projected-schedule': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } } as unknown as App.Locals],
        // a preview viewer with only this flag overridden off: every other preview panel on
        ['cfb-preview-flag-off', '../src/pages/year/[year]/team/[id].astro', 'https://gameonpaper.com/year/2026/team/333', { preview: true, flagOverrides: { 'panel-toggle-all': false, 'similar-team-seasons': false, 'print-export': false, 'cfb-rating-trajectory': false, 'cfb-ratings-shelf': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false, 'football-count-grouping': false } } as unknown as App.Locals],
        // the NFL twin, flag on: college only, so nothing changes. The NFL's own panels ('nfl-rating-trajectory',
        // 'nfl-pass-direction', ACC-2026-0361) are overridden off: test/nflTeamPanels.test.ts covers them
        ['nfl-preview', '../src/pages/nfl/year/[year]/team/[id].astro', 'https://gameonpaper.com/nfl/year/2026/team/22', { preview: true, flagOverrides: { 'panel-toggle-all': false, 'similar-team-seasons': false, 'print-export': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false, 'nfl-rating-trajectory': false, 'nfl-pass-direction': false, 'football-count-grouping': false } } as unknown as App.Locals],
    ];
    for (const [name, path, url, locals] of cases) {
        test(name, async () => {
            reads.length = 0;
            const { default: Page } = await import(/* @vite-ignore */ path);
            const html = await page.renderToString(Page, { params: { year: '2026', id: url.split('/').at(-1)! }, request: new Request(url), locals });
            expect(reads).toEqual([]);
            expect(html).toContain('Advanced Stats');
            await expect(normalize(html)).toMatchFileSnapshot(`./__rating_trajectory_byte_identity__/${name}.html`);
        });
    }
});
