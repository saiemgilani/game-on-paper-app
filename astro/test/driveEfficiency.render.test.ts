/**
 * CFBE-1g, the 'cfb-drive-efficiency' board (/year/<y>/teams/drive-efficiency), rendered from real Data API rows
 * (fixtures/README.md, cfb-drive-efficiency): the reads are mocked at the fetch, so the page's own join of
 * team_summaries and cfb.ratings runs. Every cell equals its payload column after the column's formatting, and every
 * column sorts in the order of the producer's own `_rank` for it.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_METRIC_FORMATTING_VALUES, METRIC_GLOSSARY_TERMS } from '../src/utils/constants';
import { retrieveValue, roundNumber } from '../src/utils/misc';
import { generateGlossaryItems } from '../src/resources/glossary';
import { metricHelp } from '../src/utils/metricHelp';
import { parseTable } from './helpers/tables';
import { withoutRoot } from './helpers/astroRoot';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-drive-efficiency.json.gz', import.meta.url))).toString());
const CATEGORY = 'drive-efficiency';
const KEYS = Object.keys(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]);

const reads: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        reads.push(String(url));
        const u = new URL(String(url));
        const season = u.searchParams.get('season') ?? '';
        const table = u.pathname.endsWith('/ratings') ? 'ratings' : u.pathname.endsWith('/team_summaries') ? 'team_summaries' : null;
        const data = table ? fx[season]?.[table] ?? [] : [];
        return new Response(JSON.stringify({ data, count: data.length }), { status: 200 });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const ON = { league: 'cfb', flagOverrides: { 'cfb-drive-efficiency': true } } as any;
const desktopView = (html: string) => html.replace(/<t([hd])\b[^>]*class="[^"]*\bd-md-none\b[^"]*"[^>]*>[\s\S]*?<\/t\1>/g, '');

async function board(season: number, metric: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: CATEGORY, metric },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/${CATEGORY}?sort=${metric}`),
        locals: ON,
    });
}

// the body rows of a rendered board, each with its payload row (matched on the logo's team id)
function bodyRows(html: string, season: number): { cells: string[]; row: any }[] {
    const { rows, rowHtml } = parseTable(desktopView(html));
    const payload = joined(season);
    return rows.flatMap((cells, i) => {
        if (cells.length !== KEYS.length + 2) return [];
        const id = Number(rowHtml[i].match(/team-logo-(\d+)/)?.[1]);
        return [{ cells, row: payload.find((t: any) => t.team_id === id) }];
    });
}

const joined = (season: number) => {
    const ratings = new Map(fx[season].ratings.map((r: any) => [r.team_id, r]));
    return fx[season].team_summaries.map((s: any) => ({ ...s, ...(ratings.get(s.team_id) as object) }));
};

for (const season of [2025, 2026]) {
    describe(`${season} drive-efficiency board`, () => {
        test('every team renders, and every cell is its payload column', async () => {
            const html = await board(season, 'fei_net');
            const { headers } = parseTable(desktopView(html));
            expect(headers.slice(2).map((h) => h.trim())).toEqual(Object.values(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]));
            const body = bodyRows(html, season);
            expect(body.length).toBe(joined(season).length);
            expect(new Set(body.map((b) => b.row?.team_id)).size).toBe(body.length);
            for (const { cells, row } of body) {
                expect(row, cells[1]).toBeTruthy();
                KEYS.forEach((k, i) => {
                    const [mult, p10, fixed] = SDV_TEAM_METRIC_FORMATTING_VALUES[CATEGORY][k];
                    expect(cells[2 + i], `${k} / ${row.pos_team}`).toBe(roundNumber(parseFloat(retrieveValue(row, k)) * mult, p10, fixed));
                });
            }
        }, 60_000);

        for (const key of KEYS) {
            test(`sorted by ${key}: the order is the producer's ${key}_rank`, async () => {
                const ranks = bodyRows(await board(season, key), season).map(({ row }) => row[`${key}_rank`]);
                expect(ranks.length).toBe(joined(season).length);
                expect(ranks[0]).toBe(1);
                for (let i = 1; i < ranks.length; i++) expect(ranks[i], `${key} row ${i}`).toBeGreaterThanOrEqual(ranks[i - 1]);
            }, 60_000);
        }
    });
}

// the producer has no strength faced for a few 2004-05 teams (Eastern Michigan, Middle Tennessee, Nevada, Louisiana and
// Army in 2004): a null cell is "-", as on the position-defense board, never parseFloat's NaN
test('a null strength faced is "-", not NaN', async () => {
    const row = fx[2026].team_summaries[0];
    const was = [row.def_strength_faced, row.off_strength_faced];
    row.def_strength_faced = null;
    row.off_strength_faced = null;
    try {
        const html = await board(2026, 'fei_net');
        expect(withoutRoot(html)).not.toContain('NaN');
        const { cells } = bodyRows(html, 2026).find((b) => b.row?.team_id === row.team_id)!;
        expect([cells[2 + KEYS.indexOf('def_strength_faced')], cells[2 + KEYS.indexOf('off_strength_faced')]]).toEqual(['-', '-']);
    } finally {
        [row.def_strength_faced, row.off_strength_faced] = was;
    }
}, 60_000);

test('the h3 is the short title (the long one wraps once the heading font loads: phone CLS)', async () => {
    expect((await board(2026, 'fei_net')).match(/<h3[^>]*>([^<]*)<\/h3>/)![1]).toBe('2026 Drive Efficiency');
}, 60_000);

describe('flag gating', () => {
    test('the category select offers Drive Efficiency only with the flag on (public, so an anonymous viewer gets it)', async () => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        const render = (locals: any) => container.renderToString(Page, {
            props: { season: 2025, category: 'differential', metric: 'net_adj_epa' },
            request: new Request('https://gameonpaper.com/year/2025/teams/differential'),
            locals,
        });
        expect(await render(ON)).toContain('value="drive-efficiency"');
        expect(await render({ league: 'cfb' })).toContain('value="drive-efficiency"');
        expect(await render({ league: 'cfb', flagOverrides: { 'cfb-drive-efficiency': false } })).not.toContain('drive-efficiency');
        expect(await render({ league: 'nfl', flagOverrides: { 'cfb-drive-efficiency': true } })).not.toContain('drive-efficiency');
    }, 60_000);

    test('the route is a 404 with the flag off and resolves with it on (public, so for an anonymous viewer too)', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const astro = (locals: any) => ({ params: { year: '2025', category: CATEGORY }, url: new URL(`https://gameonpaper.com/year/2025/teams/${CATEGORY}`), locals }) as any;
        expect(prepareTeamCategory(astro({}), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'fei_net' });
        expect(prepareTeamCategory(astro({ flagOverrides: { 'cfb-drive-efficiency': false } }), 'cfb')).toEqual({ notFound: true });
        expect(prepareTeamCategory(astro({ flagOverrides: { 'cfb-drive-efficiency': true } }), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'fei_net' });
        expect(prepareTeamCategory(astro({ flagOverrides: { 'cfb-drive-efficiency': true } }), 'nfl')).toEqual({ notFound: true });
    });

    test("the new glossary patterns match no column outside the drive board, so no flag-off board gains a help button", async () => {
        const { SDV_PLAYER_METRIC_CATEGORIES } = await import('../src/utils/constants');
        const added = METRIC_GLOSSARY_TERMS.filter(([, n]) => ['Adjusted EPA/Drive', 'Points per drive', 'Strength faced'].includes(n)).map(([re]) => re);
        expect(added).toHaveLength(3);
        const others = [
            ...Object.entries(SDV_TEAM_METRIC_CATEGORIES).filter(([c]) => c !== CATEGORY).flatMap(([, cols]) => Object.keys(cols)),
            ...Object.values(SDV_PLAYER_METRIC_CATEGORIES).flatMap((cols) => Object.keys(cols)),
        ];
        expect(others.length).toBeGreaterThan(50);
        expect(others.filter((k) => added.some((re) => re.test(k)))).toEqual([]);
    });

    test('the flag is public: the glossary carries the flagged terms, and the help popovers have them and link to them', () => {
        const terms = (g: ReturnType<typeof generateGlossaryItems>) => [...g.values()].flat().map((t) => t.term);
        const flagged = ['Adjusted EPA/Drive', 'Points per drive', 'Strength faced'];
        for (const t of flagged) expect(terms(generateGlossaryItems())).toContain(t);
        for (const t of flagged) expect(terms(generateGlossaryItems(true))).toContain(t);
        for (const t of flagged) expect(METRIC_GLOSSARY_TERMS.some(([, name]) => name === t)).toBe(true);
        for (const k of KEYS.filter((k) => k !== 'drivesgame_off')) expect(metricHelp(k), k).not.toBeNull();
        // the flag is 'on', so the prerendered /glossary has the anchor and the popover links to it
        for (const k of KEYS.filter((k) => k !== 'drivesgame_off')) expect(metricHelp(k)?.href, k).toMatch(/^\/glossary\/#/);
        expect(metricHelp('success_off')?.href).toMatch(/^\/glossary\/#/);
    });
});
