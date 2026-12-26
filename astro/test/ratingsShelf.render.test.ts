import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { fileURLToPath } from 'node:url';
import { normalizeAstroSnapshot } from './helpers/normalizeAstroSnapshot';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { ratingsShelfRows } from '../src/utils/ratingsShelf';
import type { SDVTeamSummary } from '../src/resources/sdv';

// ACC-2026-0301 'cfb-ratings-shelf'. Off, the team-season page is byte for byte main's: the snapshots under
// __ratings_shelf_byte_identity__/ were written by main's code (96d5d458f), before this change, with the same rows.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Alabama 2025's team_summaries row as the Data API serves it (cfb/team_summaries?season=2025&team_id=333, 2026-12-15)
const ALABAMA_2025 = {
    season: 2025, team_id: 333, pos_team: 'Alabama', conference: 'SEC', fbs_class: 'P4',
    net_adj_epa: 0.29161339777814677, net_adj_epa_rank: 13.0, EPAplay_margin: 0.07907356106906109, EPAplay_margin_rank: 34.0,
} as unknown as SDVTeamSummary;

describe('ratingsShelfRows', () => {
    test('a real row: one rating, its value, rank and basis', () => {
        const rows = ratingsShelfRows(ALABAMA_2025, 2025);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ label: 'Net Adj EPA/Play', value: 0.29161339777814677, rank: 13 });
        expect(rows[0].basis).toMatch(/quality of opponent/);
    });
    test('the season-before fallback row is no rating for this season', () => {
        expect(ratingsShelfRows(ALABAMA_2025, 2026)).toEqual([]);
    });
    test('no row, or no value: no rating; no rank: a rating with no rank', () => {
        expect(ratingsShelfRows(undefined, 2025)).toEqual([]);
        expect(ratingsShelfRows({ ...ALABAMA_2025, net_adj_epa: undefined }, 2025)).toEqual([]);
        expect(ratingsShelfRows({ ...ALABAMA_2025, net_adj_epa: 'NaN' as unknown as number }, 2025)).toEqual([]);
        expect(ratingsShelfRows({ ...ALABAMA_2025, net_adj_epa_rank: undefined }, 2025)[0].rank).toBeNull();
    });
});

let summaryRow: SDVTeamSummary | null = ALABAMA_2025;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // the team's own row (the TeamCard's read); season-wide reads get nothing
    retrieveTeamSummaries: async (p: { team_id?: unknown }) => (p.team_id != null && summaryRow ? [summaryRow] : []),
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async () => [],
    retrieveTeamSeasonUsage: async () => [],
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Alabama', name: 'Crimson Tide', abbreviation: 'ALA', color: '9e1b32', alternateColor: 'ffffff' }),
}));

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => normalizeAstroSnapshot(html.replaceAll(ROOT, '<astro-root>'));
const CFB = '../src/pages/year/[year]/team/[id].astro';
const NFL = '../src/pages/nfl/year/[year]/team/[id].astro';

describe('the Ratings panel on the season team page', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    const render = async (path: string, id: string, locals: object) => {
        const { default: Page } = await import(/* @vite-ignore */ path);
        return page.renderToString(Page, { params: { year: '2025', id }, request: new Request(`https://gameonpaper.com/year/2025/team/${id}`), locals: locals as App.Locals });
    };

    test('flag on: one row with the value, rank and basis', async () => {
        summaryRow = ALABAMA_2025;
        const html = await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true, 'method-notes': true } });
        expect(html).toContain('data-flag="cfb-ratings-shelf"');
        const shelf = html.slice(html.indexOf('data-flag="cfb-ratings-shelf"'));
        expect(shelf).toContain('Net Adj EPA/Play');
        expect(shelf).toContain('+0.29');
        expect(shelf).toContain('#13');
        expect(shelf).toContain('accounting for quality of opponent');
        // its own note: the season tables' one says "not adjusted for opponent", which contradicts the row
        const subtitle = shelf.slice(0, shelf.indexOf('<table'));
        expect(subtitle).toContain('FBS vs FBS games only.');
        expect(subtitle).not.toMatch(/not adjusted/i);
    });
    test('flag on, no rating this season (no row, or last season\'s fallback): no panel', async () => {
        summaryRow = null;
        expect(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
        summaryRow = { ...ALABAMA_2025, season: 2024 } as SDVTeamSummary;
        expect(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
    });
    test('flag on: the NFL page has no panel (college only)', async () => {
        summaryRow = { ...ALABAMA_2025, team_id: 22 } as unknown as SDVTeamSummary;
        expect(await render(NFL, '22', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
    });
    // a public viewer (every preview flag off) and a preview viewer with only this flag off
    const offCases: [string, object][] = [
        ['cfb-public', { flagOverrides: FOOTBALL_DEC22_OFF }],
        ['cfb-preview-flag-off', { preview: true, flagOverrides: { 'panel-toggle-all': false, 'similar-team-seasons': false, 'cfb-ratings-shelf': false, 'data-error-report': false, 'legal-pages': false, 'compact-view': false, 'print-export': false, 'champions': false, 'season-finder-v2': false, 'team-season-finder': false, 'league-multiples': false, 'cfb-portal-totals': false } }],
    ];
    for (const [name, locals] of offCases) {
        test(`flag off: byte for byte main's (${name})`, async () => {
            summaryRow = ALABAMA_2025;
            const html = await render(CFB, '333', locals);
            expect(html).toContain('Advanced Stats');
            expect(html).not.toContain('cfb-ratings-shelf');
            await expect(normalize(html)).toMatchFileSnapshot(`./__ratings_shelf_byte_identity__/${name}.html`);
        });
    }
});
