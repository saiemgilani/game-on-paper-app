import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { fileURLToPath } from 'node:url';
import { normalizeAstroSnapshot } from './helpers/normalizeAstroSnapshot';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { rankMoves, ratingsShelfRows, TEAM_RATING_COLUMNS, type TeamRatingRow, type TeamRatingWeek } from '../src/utils/ratingsShelf';
import ALABAMA_WEEKS from './fixtures/ratings-weekly-cfb-2025-333.json';
import type { SDVTeamSummary } from '../src/resources/sdv';

// ACC-2026-0301 'cfb-ratings-shelf'. Off, the team-season page is byte for byte main's: the snapshots under
// __ratings_shelf_byte_identity__/ were written by main's code (96d5d458f), before this change, with the same rows.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Alabama 2025's team_summaries row as the Data API serves it (cfb/team_summaries?season=2025&team_id=333, 2026-12-15)
const ALABAMA_2025 = {
    season: 2025, team_id: 333, pos_team: 'Alabama', conference: 'SEC', fbs_class: 'P4',
    net_adj_epa: 0.29161339777814677, net_adj_epa_rank: 13.0, EPAplay_margin: 0.07907356106906109, EPAplay_margin_rank: 34.0,
} as unknown as SDVTeamSummary;

// Alabama's and Miami's rows of the cfb_ratings release's 2025 file, the producer of cfb/ratings (2026-12-26)
const RATINGS_2025: TeamRatingRow[] = [
    { season: 2025, team_id: 2390, adj_off_epa: 0.16919614869319133, adj_def_epa: -0.26763931689936604, adj_net: 0.43683546559255737, fei_off: 0.622996633211093, fei_def: -1.1367656678591962, fei_net: 1.7597623010702892, off_rank: 16, def_rank: 5, net_rank: 6, fei_off_rank: 28, fei_def_rank: 5, fei_net_rank: 6 },
    { season: 2025, team_id: 333, adj_off_epa: 0.14908951750823787, adj_def_epa: -0.14252388026990886, adj_net: 0.29161339777814677, fei_off: 0.6724805659750492, fei_def: -0.45559914128265905, fei_net: 1.1280797072577082, off_rank: 19, def_rank: 23, net_rank: 13, fei_off_rank: 25, fei_def_rank: 31, fei_net_rank: 16 },
];

describe('ratingsShelfRows', () => {
    test("the season's ratings row: six ratings, and its net is the summary's own", () => {
        const rows = ratingsShelfRows(ALABAMA_2025, 2025, RATINGS_2025[1]);
        expect(rows.map((r) => [r.label, r.value.toFixed(2), r.rank])).toEqual([
            ['Net Adj EPA/Play', '0.29', 13], ['Off Adj EPA/Play', '0.15', 19], ['Def Adj EPA/Play', '-0.14', 23],
            ['Net Adj EPA/Drive', '1.13', 16], ['Off Adj EPA/Drive', '0.67', 25], ['Def Adj EPA/Drive', '-0.46', 31],
        ]);
        expect([rows[0].value, rows[0].rank]).toEqual([Number(ALABAMA_2025.net_adj_epa), Number(ALABAMA_2025.net_adj_epa_rank)]);
        expect(rows[1].value - rows[2].value).toBeCloseTo(rows[0].value, 9);
        expect(rows[4].value - rows[5].value).toBeCloseTo(rows[3].value, 9);
    });
    test("a missing value has no row; another season's row, or no row, is the summary's one number", () => {
        expect(ratingsShelfRows(ALABAMA_2025, 2025, { ...RATINGS_2025[1], fei_off: null, off_rank: null }).map((r) => [r.label, r.rank])).toEqual([
            ['Net Adj EPA/Play', 13], ['Off Adj EPA/Play', null], ['Def Adj EPA/Play', 23], ['Net Adj EPA/Drive', 16], ['Def Adj EPA/Drive', 31]]);
        for (const none of [null, undefined, { ...RATINGS_2025[1], season: 2024 }]) expect(ratingsShelfRows(ALABAMA_2025, 2025, none)).toHaveLength(1);
    });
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

describe('rankMoves', () => {
    const weeks = ALABAMA_WEEKS.rows as TeamRatingWeek[];
    test("Alabama's 2025 weeks: what its last game did, and its best and worst rank from its fourth game on", () => {
        // week 5 was its fourth FBS game; #71 in week 1 came after one. The title game (week 15) cost a place; week 16 was Army-Navy
        expect(rankMoves(weeks, 'net_rank')).toEqual({ change: -1, high: { rank: 2, week: 6 }, low: { rank: 11, week: 15 } });
        // a week off is not a week without change: week 13's rank is set against week 11's, before its tenth FBS game
        expect(rankMoves(weeks.slice(0, 13), 'net_rank')!.change).toBe(Number(weeks[10].net_rank) - Number(weeks[12].net_rank));
    });
    test('no ranked week is null; too few games have no high or low; one week has no change', () => {
        expect(rankMoves([], 'net_rank')).toBeNull();
        expect(rankMoves([{ through_week: 1, games: 1, net_rank: null }], 'net_rank')).toBeNull();
        expect(rankMoves(weeks.slice(0, 1), 'net_rank')).toEqual({ change: null, high: null, low: null });
        expect(rankMoves(weeks.slice(0, 3), 'net_rank')).toEqual({ change: 11, high: null, low: null });
    });
});

let summaryRow: SDVTeamSummary | null = ALABAMA_2025;
let weekRows: TeamRatingWeek[] | null = [];
const feed: { reads: string[]; rows: TeamRatingRow[]; status: number } = { reads: [], rows: RATINGS_2025, status: 200 };
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: unknown) => {
        if (!/\/ratings\?/.test(String(url))) return new Response('{"data":[]}', { status: 200 });
        feed.reads.push(String(url));
        return new Response(JSON.stringify({ data: feed.rows, next: null }), { status: feed.status });
    },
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
    retrieveTeamRatingsWeekly: async () => weekRows,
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
    beforeEach(() => { feed.reads = []; feed.rows = RATINGS_2025; feed.status = 200; weekRows = []; });
    const render = async (path: string, id: string, locals: object) => {
        const { default: Page } = await import(/* @vite-ignore */ path);
        return page.renderToString(Page, { params: { year: '2025', id }, request: new Request(`https://gameonpaper.com/year/2025/team/${id}`), locals: locals as App.Locals });
    };

    test('flag on: a row a rating, with the value, rank and basis, from one read of the season', async () => {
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
        const table = shelf.slice(shelf.indexOf('<table'), shelf.indexOf('</table>'));
        for (const cell of ['Off Adj EPA/Play', '-0.14', '#23', 'Def Adj EPA/Drive', '-0.46', '#31']) expect(table).toContain(cell);
        expect(table).not.toMatch(/NaN|undefined|null/);
        expect(feed.reads).toHaveLength(1);
        const query = new URL(feed.reads[0]).searchParams;
        expect([query.get('season'), query.get('team_id'), query.get('select')]).toEqual(['2025', null, TEAM_RATING_COLUMNS.join(',')]);
    });
    test('with its weeks: change, high and low beside each rank, and the chart stays behind its own flag', async () => {
        summaryRow = ALABAMA_2025; weekRows = ALABAMA_WEEKS.rows as TeamRatingWeek[];
        const flags = { 'cfb-ratings-shelf': true, 'cfb-rating-trajectory': false };
        const html = await render(CFB, '333', { flagOverrides: flags });
        const shelf = html.slice(html.indexOf('data-flag="cfb-ratings-shelf"')).split('</table>')[0].replace(/\s+/g, ' ');
        for (const cell of ['>Change<', '>High<', '>Low<', '>▼ 1<', 'title="Week 6">#2<', 'title="Week 15">#11<']) expect(shelf).toContain(cell);
        expect(shelf).toContain('High and low start at its 4th FBS game and stop before the postseason.');
        expect(shelf).not.toMatch(/NaN|undefined|null/);
        expect(html).not.toContain('id="rating-trajectory"');
        weekRows = null;
        const failed = await render(CFB, '333', { flagOverrides: flags });
        expect(failed).toContain('data-flag="cfb-ratings-shelf"');
        expect(failed).not.toContain('>High<');
    });
    test('a failed ratings read, or a season without the team: the summary row alone', async () => {
        summaryRow = ALABAMA_2025;
        const shelfOf = (html: string) => html.slice(html.indexOf('data-flag="cfb-ratings-shelf"')).split('</table>')[0];
        feed.status = 500;
        const failed = shelfOf(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } }));
        feed.status = 200; feed.rows = [RATINGS_2025[0]];
        const absent = shelfOf(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } }));
        for (const shelf of [failed, absent]) {
            expect(shelf).toContain('Net Adj EPA/Play');
            expect(shelf).not.toContain('EPA/Drive');
        }
    });
    test('a render around a failed ratings read is not kept', async () => {
        summaryRow = ALABAMA_2025;
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const header = async () => {
            const headers = new Headers();
            // the public panels whose reads are stubbed empty here keep a render out of the cache too, so they are off
            await loadSeasonTeam({
                params: { year: '2025', id: '333' }, url: new URL('https://gameonpaper.com/year/2025/team/333'), cache: { set: () => {} }, response: { headers },
                locals: { flagOverrides: { 'cfb-ratings-shelf': true, 'cfb-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false } },
            } as any, 'cfb');
            return headers.get('Cache-Control');
        };
        expect(await header()).toBeNull();
        feed.status = 500;
        expect(await header()).toBe('no-store');
    });
    test('flag on, no rating this season (no row, or last season\'s fallback): no panel', async () => {
        feed.rows = [];
        summaryRow = null;
        expect(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
        summaryRow = { ...ALABAMA_2025, season: 2024 } as SDVTeamSummary;
        expect(await render(CFB, '333', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
    });
    test('flag on: the NFL page has no panel (college only)', async () => {
        summaryRow = { ...ALABAMA_2025, team_id: 22 } as unknown as SDVTeamSummary;
        expect(await render(NFL, '22', { flagOverrides: { 'cfb-ratings-shelf': true } })).not.toContain('cfb-ratings-shelf');
        expect(feed.reads).toEqual([]);
    });
    // a public viewer (every preview flag off) and a preview viewer with only this flag off
    const offCases: [string, object][] = [
        ['cfb-public', { flagOverrides: FOOTBALL_DEC22_OFF }],
        ['cfb-preview-flag-off', { preview: true, flagOverrides: { 'task-navigation': false, 'panel-toggle-all': false, 'similar-team-seasons': false, 'cfb-ratings-shelf': false, 'data-error-report': false, 'legal-pages': false, 'compact-view': false, 'print-export': false, 'champions': false, 'season-finder-v2': false, 'team-season-finder': false, 'league-multiples': false, 'cfb-portal-totals': false, 'cfb-availability': false } }],
    ];
    for (const [name, locals] of offCases) {
        test(`flag off: byte for byte main's (${name})`, async () => {
            summaryRow = ALABAMA_2025;
            const html = await render(CFB, '333', locals);
            expect(html).toContain('Advanced Stats');
            expect(html).not.toContain('cfb-ratings-shelf');
            expect(feed.reads).toEqual([]);
            await expect(normalize(html)).toMatchFileSnapshot(`./__ratings_shelf_byte_identity__/${name}.html`);
        });
    }
});
