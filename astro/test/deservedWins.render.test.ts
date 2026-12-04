/**
 * CFBE-5g, the 'cfb-deserved-wins' board (/year/<y>/teams/deserved-wins), rendered from real Data API rows
 * (fixtures/README.md, cfb-deserved-wins): the read is mocked at the fetch, so the page's own select runs. Every cell
 * equals its payload column after the column's formatting, the two ranked columns sort in the producer's `_rank`
 * order, the two unranked ones are never the sort, and the season's fit span is printed as the producer labels it.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_METRIC_FORMATTING_VALUES, SDV_TEAM_UNRANKED_COLUMNS, METRIC_GLOSSARY_TERMS } from '../src/utils/constants';
import { retrieveValue, roundNumber } from '../src/utils/misc';
import { generateGlossaryItems } from '../src/resources/glossary';
import { FLAGS } from '../src/utils/features';
import { metricHelp } from '../src/utils/metricHelp';
import { parseTable } from './helpers/tables';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-deserved-wins.json.gz', import.meta.url))).toString());
const CATEGORY = 'deserved-wins';
const KEYS = Object.keys(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]);
const RANKED = KEYS.filter((k) => !SDV_TEAM_UNRANKED_COLUMNS.includes(k));
// CONSTRUCTED edge cases, served under season numbers no real season has (never mistaken for real rows): no real
// full season has a team under 8 games, so 2101 is the 2026 rows with one team's games set to 5 (an early-season
// board); 2102 is an empty read (a failed or missing season); 2103 is the 2026 rows with no span value.
const CONSTRUCTED: Record<string, { team_summaries: any[] }> = {
    2101: { team_summaries: fx[2026].team_summaries.map((r: any, i: number) => (i === 0 ? { ...r, paper_index_games_n: 5 } : r)) },
    2102: { team_summaries: [] },
    2103: { team_summaries: fx[2026].team_summaries.map((r: any) => ({ ...r, paper_index_span: null })) },
};

const reads: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        reads.push(String(url));
        const u = new URL(String(url));
        const data = u.pathname.endsWith('/team_summaries') ? (fx[u.searchParams.get('season') ?? ''] ?? CONSTRUCTED[u.searchParams.get('season') ?? ''])?.team_summaries ?? [] : [];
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

const ON = { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': true } } as any;
const desktopView = (html: string) => html.replace(/<t([hd])\b[^>]*class="[^"]*\bd-md-none\b[^"]*"[^>]*>[\s\S]*?<\/t\1>/g, '');

async function board(season: number, metric: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: CATEGORY, metric },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/${CATEGORY}?sort=${metric}`),
        locals: ON,
    });
}

const payload = (season: number) => fx[season].team_summaries;
function bodyRows(html: string, season: number): { cells: string[]; row: any }[] {
    const { rows, rowHtml } = parseTable(desktopView(html));
    return rows.flatMap((cells, i) => {
        if (cells.length !== KEYS.length + 2) return [];
        const id = Number(rowHtml[i].match(/team-logo-(\d+)/)?.[1]);
        return [{ cells, row: payload(season).find((t: any) => t.team_id === id) }];
    });
}

for (const season of [2009, 2023, 2025, 2026]) {
    describe(`${season} deserved-wins board`, () => {
        test('every team renders, and every cell is its payload column', async () => {
            const html = await board(season, 'luck_wins');
            const { headers } = parseTable(desktopView(html));
            expect(headers.slice(2).map((h) => h.trim())).toEqual(Object.values(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]));
            const body = bodyRows(html, season);
            expect(body.length).toBe(payload(season).length);
            expect(new Set(body.map((b) => b.row?.team_id)).size).toBe(body.length);
            for (const { cells, row } of body) {
                expect(row, cells[1]).toBeTruthy();
                KEYS.forEach((k, i) => {
                    const [mult, p10, fixed] = SDV_TEAM_METRIC_FORMATTING_VALUES[CATEGORY][k];
                    expect(cells[2 + i], `${k} / ${row.pos_team}`).toBe(roundNumber(parseFloat(retrieveValue(row, k)) * mult, p10, fixed));
                });
            }
        }, 60_000);

        for (const key of RANKED) {
            test(`sorted by ${key}: the order and Rk are the producer's ${key}_rank`, async () => {
                const body = bodyRows(await board(season, key), season);
                const ranks = body.map(({ row }) => row[`${key}_rank`]);
                expect(ranks.length).toBe(payload(season).length);
                expect(ranks[0]).toBe(1);
                for (let i = 1; i < ranks.length; i++) expect(ranks[i], `${key} row ${i}`).toBeGreaterThanOrEqual(ranks[i - 1]);
                for (const { cells, row } of body) expect(cells[0]).toBe(String(row[`${key}_rank`]));
            }, 60_000);
        }
    });
}

describe('the season fit span is printed as the producer labels it, with the model-estimate framing', () => {
    for (const [season, label] of [[2009, 'Outside the fit window'], [2023, 'In-sample season'], [2025, 'Holdout season'], [2026, 'Outside the fit window']] as const) {
        test(`${season}: ${label}`, async () => {
            const html = await board(season, 'luck_wins');
            expect(html).toContain(`<strong>Deserved wins are a model estimate. ${label}:</strong>`);
            for (const other of ['In-sample season', 'Holdout season', 'Outside the fit window', 'Fit window not published'].filter((l) => l !== label)) expect(html).not.toContain(other);
            expect(html).not.toContain('Data shown is from FBS vs FBS games only.');
            expect(html).toContain('The model has no home-field term, so home teams beat their Deserved Win % slightly more often than it says');
            expect(html).not.toContain('fewer than 8 games');
        }, 60_000);
    }

    test('the model-estimate line stays when the read is empty (no label) or the span is missing (says so) (constructed)', async () => {
        const empty = await board(2102, 'luck_wins');
        expect(empty).toContain('<strong>Deserved wins are a model estimate.</strong>');
        expect(empty).not.toContain('Fit window');
        const noSpan = await board(2103, 'luck_wins');
        expect(noSpan).toContain('<strong>Deserved wins are a model estimate. Fit window not published:</strong>');
        for (const html of [empty, noSpan]) {
            for (const l of ['In-sample season', 'Holdout season', 'Outside the fit window']) expect(html).not.toContain(l);
        }
    }, 60_000);

    test('a team under 8 games adds the z-score caveat (constructed)', async () => {
        expect(await board(2101, 'luck_wins')).toContain('Some teams have played fewer than 8 games here; their luck z-scores are not on a normal scale yet.');
    }, 60_000);

    test('no luck column is shaded on the good/bad ramp', async () => {
        const { rowHtml } = parseTable(desktopView(await board(2025, 'luck_wins')));
        expect(rowHtml.join('')).not.toMatch(/hulk-bg-level-/);
    }, 60_000);
});

// Hand numbers from the published release (sportsdataverse-data espn_cfb_team_summaries, cfb_team_summaries_<y>.parquet,
// downloaded 2026-12-01; it equals the Data API on every row of both seasons): deserved_wins, luck_wins, luck_z, ranks.
describe('spot-check against the published dataset', () => {
    const SPOT = [
        // season, team_id, Rk (luck_wins_rank), Wins Over Deserved, Luck Z-Score, Deserved Wins, Games
        [2026, 2636, 'UTSA', '1', '3.1', '2.83', '6.9', '12'], // 6.932079 deserved, +3.067921, z 2.829820
        [2025, 258, 'Virginia', '2', '2.1', '2.26', '8.9', '14'], // 8.857011, +2.142989, z 2.264041 (luck_z_rank 1)
        [2025, 276, 'Marshall', '136', '-2.9', '-3.01', '7.9', '12'], // 7.937878, -2.937878, z -3.007065
    ] as const;
    for (const [season, id, name, ...cells] of SPOT) {
        test(`${season} ${name}`, async () => {
            const row = bodyRows(await board(season, 'luck_wins'), season).find((b) => b.row?.team_id === id);
            expect(row?.cells[1]).toContain(name);
            expect([row!.cells[0], ...row!.cells.slice(2)]).toEqual(cells);
        }, 60_000);
    }
});

describe('the board reads only published columns', () => {
    test('one team_summaries read, with the board\'s select and no _rank for an unranked column', async () => {
        reads.length = 0;
        await board(2025, 'luck_wins');
        const read = reads.map((r) => new URL(r)).filter((u) => u.pathname.endsWith('/team_summaries'));
        expect(read).toHaveLength(1);
        const select = read[0].searchParams.get('select')!.split(',');
        for (const k of KEYS) expect(select).toContain(k);
        for (const k of RANKED) expect(select).toContain(`${k}_rank`);
        for (const k of SDV_TEAM_UNRANKED_COLUMNS) expect(select).not.toContain(`${k}_rank`);
        expect(select).toContain('paper_index_span');
    }, 60_000);
});

describe('flag gating and sorting', () => {
    test('the category select offers Deserved Wins only with the flag on, and never an unranked column as a sort', async () => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        const render = (locals: any, category = 'differential', metric = 'net_adj_epa') => container.renderToString(Page, {
            props: { season: 2025, category, metric },
            request: new Request(`https://gameonpaper.com/year/2025/teams/${category}`),
            locals,
        });
        expect(await render(ON)).toContain('value="deserved-wins"');
        // the flag is on: a public viewer gets the option, and the flag overridden off takes it away
        expect(await render({ league: 'cfb' })).toContain('value="deserved-wins"');
        expect(await render({ league: 'cfb', flagOverrides: { 'cfb-deserved-wins': false } })).not.toContain('deserved-wins');
        expect(await render({ league: 'cfb', flagOverrides: { 'cfb-drive-efficiency': true, 'cfb-deserved-wins': false } })).not.toContain('deserved-wins');
        expect(await render({ league: 'nfl', flagOverrides: { 'cfb-deserved-wins': true } })).not.toContain('deserved-wins');
        const own = await render(ON, CATEGORY, 'luck_wins');
        for (const k of RANKED) expect(own).toContain(`value="${k}"`);
        for (const k of SDV_TEAM_UNRANKED_COLUMNS) expect(own).not.toContain(`value="${k}"`);
    }, 60_000);

    test('the route is a 404 with the flag off, resolves with it on, and an unranked ?sort= falls back to the default', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const astro = (locals: any, sort = '') => ({ params: { year: '2025', category: CATEGORY }, url: new URL(`https://gameonpaper.com/year/2025/teams/${CATEGORY}${sort}`), locals }) as any;
        const on = { flagOverrides: { 'cfb-deserved-wins': true } };
        expect(prepareTeamCategory(astro({ flagOverrides: { 'cfb-deserved-wins': false } }), 'cfb')).toEqual({ notFound: true });
        expect(prepareTeamCategory(astro({}), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
        expect(prepareTeamCategory(astro(on), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
        expect(prepareTeamCategory(astro(on, '?sort=luck_z'), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_z' });
        for (const k of SDV_TEAM_UNRANKED_COLUMNS) expect(prepareTeamCategory(astro(on, `?sort=${k}`), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
        expect(prepareTeamCategory(astro(on), 'nfl')).toEqual({ notFound: true });
        // the fallback is this board's alone: another board keeps whatever ?sort= it is given, as before
        const net = { params: { year: '2025', category: 'differential' }, url: new URL('https://gameonpaper.com/year/2025/teams/differential?sort=deserved_wins'), locals: {} } as any;
        expect(prepareTeamCategory(net, 'cfb')).toEqual({ season: 2025, category: 'differential', metric: 'deserved_wins' });
    });

    test('the new glossary patterns match no column outside this board, so no flag-off board gains a help button', async () => {
        const { SDV_PLAYER_METRIC_CATEGORIES } = await import('../src/utils/constants');
        const added = METRIC_GLOSSARY_TERMS.filter(([, n]) => ['Deserved wins', 'Luck (wins over deserved)'].includes(n)).map(([re]) => re);
        expect(added).toHaveLength(2);
        const others = [
            ...Object.entries(SDV_TEAM_METRIC_CATEGORIES).filter(([c]) => c !== CATEGORY).flatMap(([, cols]) => Object.keys(cols)),
            ...Object.values(SDV_PLAYER_METRIC_CATEGORIES).flatMap((cols) => Object.keys(cols)),
            'turnover_luck', 'turnover_luck_off', 'turnover_luck_def', 'luck_wins_rank', 'luck_z_rank', 'luck_z_conf_pct',
        ];
        expect(others.filter((k) => added.some((re) => re.test(k)))).toEqual([]);
    });

    test('the glossary has the flagged terms while the flag is on and not at preview; the help popovers link to them', () => {
        const terms = (g: ReturnType<typeof generateGlossaryItems>) => [...g.values()].flat().map((t) => t.term);
        const flagged = ['Deserved wins', 'Luck (wins over deserved)'];
        // the flag is on, so the public glossary has them; back at 'preview' it does not
        for (const t of flagged) expect(terms(generateGlossaryItems())).toContain(t);
        const was = FLAGS['cfb-deserved-wins'];
        FLAGS['cfb-deserved-wins'] = 'preview';
        try { for (const t of flagged) expect(terms(generateGlossaryItems())).not.toContain(t); } finally { FLAGS['cfb-deserved-wins'] = was; }
        for (const t of flagged) expect(terms(generateGlossaryItems(true))).toContain(t);
        for (const k of ['luck_wins', 'luck_z', 'deserved_wins']) {
            expect(metricHelp(k), k).not.toBeNull();
            // public glossary entries now, so the popover links to its entry
            expect(metricHelp(k)?.href?.startsWith('/glossary/#'), k).toBe(true);
        }
        expect(metricHelp('paper_index_games_n')).toBeNull();
        // the definition says what "deserved" means and that it is a model estimate
        const def = [...generateGlossaryItems(true).values()].flat().find((t) => t.term === 'Deserved wins')!.definition;
        expect(def).toMatch(/^A model estimate/);
        expect(def).toContain('&quot;Deserved&quot; means only this');
    });
});
