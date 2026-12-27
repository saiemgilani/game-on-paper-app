/**
 * CFBE-5g, the 'cfb-deserved-wins' board (/year/<y>/teams/deserved-wins), rendered from real Data API rows
 * (fixtures/README.md, cfb-deserved-wins): the read is mocked at the fetch, so the page's own select runs. Every cell
 * equals its payload column after the column's formatting, the two ranked columns sort in the producer's `_rank`
 * order, the unranked ones (Wins, Deserved Wins, Games Counted) are never the sort, the season's fit span is printed as
 * the producer labels it, and Wins prints paper_index_wins as served or the dash, never a number worked out on the page.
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
//
// paper_index_wins (cfbfastR-cfb-data #188, served from sdv-db #291): the real rows carry it as the Data API served it
// on 2026-12-04, a value on every 2025 and 2026 row (each equal to the producer's identity, wins == deserved_wins +
// luck_wins) and a null on every 2009 and 2023 row (loaded before the producer published it). The mock refuses a
// select naming a column no row of the season has (sdv-db's build_select refuses a column its table lacks; a season's
// rows stand in for the table here). 2104 is CONSTRUCTED: the 2025 rows with the first
// row's paper_index_wins set to null and the second's to one more than the identity, so a page that worked wins out
// from the luck columns would print a different number there than the payload's.
const WITH_WINS = fx[2025].team_summaries.map((r: any, i: number) => (
    i === 0 ? { ...r, paper_index_wins: null } : i === 1 ? { ...r, paper_index_wins: Math.round(r.deserved_wins + r.luck_wins) + 1 } : r
));
// the Data API as served on 2026-12-04: Wins for 2025-2026, none yet for earlier seasons
const SERVES_WINS: Record<number, boolean> = { 2009: false, 2023: false, 2025: true, 2026: true };
const CONSTRUCTED: Record<string, { team_summaries: any[] }> = {
    2101: { team_summaries: fx[2026].team_summaries.map((r: any, i: number) => (i === 0 ? { ...r, paper_index_games_n: 5 } : r)) },
    2102: { team_summaries: [] },
    2103: { team_summaries: fx[2026].team_summaries.map((r: any) => ({ ...r, paper_index_span: null })) },
    2104: { team_summaries: WITH_WINS },
    // a Data API that does not serve the column at all (as before sdv-db #291): the rows lack the key, so the mock 400s
    2105: { team_summaries: fx[2025].team_summaries.map(({ paper_index_wins: _, ...r }: any) => r) },
};

const reads: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        reads.push(String(url));
        const u = new URL(String(url));
        const data = u.pathname.endsWith('/team_summaries') ? (fx[u.searchParams.get('season') ?? ''] ?? CONSTRUCTED[u.searchParams.get('season') ?? ''])?.team_summaries ?? [] : [];
        // the API's own refusal of a column its table does not have (sdv-db api/query.py build_select)
        const unknown = data.length ? (u.searchParams.get('select') ?? '').split(',').filter((c) => !data.some((r: any) => Object.hasOwn(r, c))) : [];
        if (unknown.length) return new Response(JSON.stringify({ detail: `unknown select column(s) [${unknown.map((c) => `'${c}'`).join(', ')}]` }), { status: 400, statusText: 'Bad Request' });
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

async function board(season: number, metric: string, locals = ON) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: CATEGORY, metric },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/${CATEGORY}?sort=${metric}`),
        locals,
    });
}

const payload = (season: number) => (fx[season] ?? CONSTRUCTED[season]).team_summaries;
// a cell is its payload column after the column's formatting; a missing value is the site's dash, never a number
const expectedCell = (row: any, k: string) => {
    const [mult, p10, fixed] = SDV_TEAM_METRIC_FORMATTING_VALUES[CATEGORY][k];
    return retrieveValue(row, k) == null ? '-' : roundNumber(parseFloat(retrieveValue(row, k)) * mult, p10, fixed);
};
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
                KEYS.forEach((k, i) => expect(cells[2 + i], `${k} / ${row.pos_team}`).toBe(expectedCell(row, k)));
                // Wins is the payload's integer as served, or the dash where the season has none yet
                expect(cells[2 + KEYS.indexOf('paper_index_wins')], row.pos_team).toBe(SERVES_WINS[season] ? String(row.paper_index_wins) : '-');
            }
            expect(body.every(({ row }) => (row.paper_index_wins != null) === SERVES_WINS[season])).toBe(true);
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
// Wins from the 2026-12-03 republish, which first carries paper_index_wins (cfbfastR-cfb-data cfb_team_summaries CSVs).
describe('spot-check against the published dataset', () => {
    const SPOT = [
        // season, team_id, Rk (luck_wins_rank), Wins, Deserved Wins, Wins Over Deserved, Luck Z-Score, Games. Wins is
        // paper_index_wins as the Data API served it on 2026-12-04 (each = deserved + wins over deserved, the identity)
        [2026, 2636, 'UTSA', '1', '10', '6.9', '3.1', '2.83', '12'], // 6.932079 deserved, +3.067921, z 2.829820
        [2025, 258, 'Virginia', '2', '11', '8.9', '2.1', '2.26', '14'], // 8.857011, +2.142989, z 2.264041 (luck_z_rank 1)
        [2025, 276, 'Marshall', '136', '5', '7.9', '-2.9', '-3.01', '12'], // 7.937878, -2.937878, z -3.007065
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
    const teamReads = () => reads.map((r) => new URL(r)).filter((u) => u.pathname.endsWith('/team_summaries')).map((u) => u.searchParams.get('select')!.split(','));

    test('one read, with the board\'s select and no _rank for an unranked column', async () => {
        reads.length = 0;
        await board(2025, 'luck_wins');
        const read = teamReads();
        expect(read).toHaveLength(1);
        const select = read[0];
        for (const k of KEYS) expect(select).toContain(k);
        for (const k of RANKED) expect(select).toContain(`${k}_rank`);
        for (const k of SDV_TEAM_UNRANKED_COLUMNS) expect(select).not.toContain(`${k}_rank`);
        expect(select).toContain('paper_index_span');
    }, 60_000);

    test('a season without paper_index_wins is still one read: a null prints the dash, nothing reads again', async () => {
        reads.length = 0;
        const html = await board(2023, 'luck_wins');
        expect(teamReads()).toHaveLength(1);
        expect(bodyRows(html, 2023).length).toBe(payload(2023).length);
    }, 60_000);

    test('a Data API without the column refuses the read: one read, no retry without it, and an empty board (constructed 2105)', async () => {
        reads.length = 0;
        const html = await board(2105, 'luck_wins');
        expect(teamReads()).toHaveLength(1);
        expect(teamReads()[0]).toContain('paper_index_wins');
        expect(bodyRows(html, 2105)).toHaveLength(0);
    }, 60_000);
});

describe('the Wins column (paper_index_wins) prints the payload value, beside deserved wins (constructed 2104)', () => {
    test('the row reads wins, deserved wins, then luck', async () => {
        const { headers } = parseTable(desktopView(await board(2104, 'luck_wins')));
        expect(headers.slice(2).map((h) => h.trim())).toEqual(['Wins', 'Deserved Wins', 'Wins Over Deserved', 'Luck Z-Score', 'Games Counted']);
    }, 60_000);

    test('every Wins cell is its payload value, a null is the dash, and nothing is worked out from luck_wins', async () => {
        const body = bodyRows(await board(2104, 'luck_wins'), 2104);
        expect(body.length).toBe(WITH_WINS.length);
        const col = 2 + KEYS.indexOf('paper_index_wins');
        for (const { cells, row } of body) {
            KEYS.forEach((k, i) => expect(cells[2 + i], `${k} / ${row.pos_team}`).toBe(expectedCell(row, k)));
            expect(cells[col], row.pos_team).toBe(row.paper_index_wins == null ? '-' : String(row.paper_index_wins));
        }
        const [nul, off] = [WITH_WINS[0], WITH_WINS[1]];
        expect(body.find((b) => b.row.team_id === nul.team_id)!.cells[col]).toBe('-');
        // the row whose payload breaks the identity prints the payload, not deserved + luck
        expect(body.find((b) => b.row.team_id === off.team_id)!.cells[col]).toBe(String(Math.round(off.deserved_wins + off.luck_wins) + 1));
    }, 60_000);

    test('Wins is not a sort: no dropdown option, ?sort=paper_index_wins falls back to Wins Over Deserved, and it is unshaded', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const astro = { params: { year: '2025', category: CATEGORY }, url: new URL(`https://gameonpaper.com/year/2025/teams/${CATEGORY}?sort=paper_index_wins`), locals: { flagOverrides: { 'cfb-deserved-wins': true } } } as any;
        expect(prepareTeamCategory(astro, 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
        const html = await board(2104, 'luck_wins');
        expect(html).not.toContain('value="paper_index_wins"');
        const { rowHtml } = parseTable(desktopView(html));
        expect(rowHtml.join('')).not.toMatch(/hulk-bg-level-/);
        // the Wins cell itself: exactly the plain centred cell, so dropping it from the style lists cannot pass here
        const col = 2 + KEYS.indexOf('paper_index_wins');
        const winsCells = rowHtml.map((h) => [...h.matchAll(/<td\b[^>]*>/g)][col]?.[0]).filter(Boolean);
        expect(winsCells.length).toBe(WITH_WINS.length);
        // a value's cell carries the (empty) ramp class, a null's is the dash cell; never "null" or a ramp level
        for (const td of winsCells) expect(td).toMatch(/^<td class="text-center ?" colspan="1">$/);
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
        // the two counts carry hover text but no glossary entry
        expect(metricHelp('paper_index_games_n')).toBeNull();
        expect(metricHelp('paper_index_wins')).toBeNull();
        // the definition says what "deserved" means and that it is a model estimate
        const def = [...generateGlossaryItems(true).values()].flat().find((t) => t.term === 'Deserved wins')!.definition;
        expect(def).toMatch(/^A model estimate/);
        expect(def).toContain('&quot;Deserved&quot; means only this');
    });
});

// G25 'deserved-wins-sort' (preview): Wins and Deserved Wins become sorts the page ranks itself. Real 2025 rows, plus
// 2104 (one null Wins) and 2023 (no Wins at all).
describe('G25 Wins and Deserved Wins as sorts', () => {
    const SORT_ON = { league: 'cfb', flagOverrides: { 'cfb-deserved-wins': true, 'deserved-wins-sort': true } } as any;
    const sorted = async (season: number, metric: string, locals = SORT_ON) => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        return container.renderToString(Page, {
            props: { season, category: CATEGORY, metric },
            request: new Request(`https://gameonpaper.com/year/${season}/teams/${CATEGORY}?sort=${metric}`),
            locals,
        });
    };
    const route = async (sort: string, locals: any) => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        return prepareTeamCategory({ params: { year: '2025', category: CATEGORY }, url: new URL(`https://gameonpaper.com/year/2025/teams/${CATEGORY}?sort=${sort}`), locals } as any, 'cfb');
    };

    test('the route keeps ?sort= for the two with the flag on; Games Counted and the flag off still fall back', async () => {
        for (const k of ['deserved_wins', 'paper_index_wins']) {
            expect(await route(k, SORT_ON)).toEqual({ season: 2025, category: CATEGORY, metric: k });
            expect(await route(k, { flagOverrides: { 'cfb-deserved-wins': true } })).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
        }
        expect(await route('paper_index_games_n', SORT_ON)).toEqual({ season: 2025, category: CATEGORY, metric: 'luck_wins' });
    });

    test('the sort menu offers the two, and only with the flag on', async () => {
        const html = await sorted(2025, 'luck_wins');
        for (const k of ['deserved_wins', 'paper_index_wins']) expect(html).toContain(`value="${k}"`);
        expect(html).not.toContain('value="paper_index_games_n"');
        const off = await board(2025, 'luck_wins');
        for (const k of ['deserved_wins', 'paper_index_wins']) expect(off).not.toContain(`value="${k}"`);
    }, 60_000);

    test('Deserved Wins: the same teams as the default board, highest first, ranked 1..n with ties sharing T-n', async () => {
        const html = await sorted(2025, 'deserved_wins');
        expect(html).toContain('data-flag="deserved-wins-sort"');
        const body = bodyRows(html, 2025);
        expect(new Set(body.map((b) => b.row.team_id))).toEqual(new Set(bodyRows(await board(2025, 'luck_wins'), 2025).map((b) => b.row.team_id)));
        const values = body.map((b) => b.row.deserved_wins as number);
        expect(values).toEqual(values.toSorted((a, b) => b - a));
        const { rows } = parseTable(desktopView(html));
        const ranks = rows.filter((c) => c.length === KEYS.length + 2).map((c) => c[0]);
        body.forEach(({ row }, i) => {
            const ahead = values.filter((v) => v > row.deserved_wins).length;
            const tied = values.filter((v) => v === row.deserved_wins).length > 1;
            expect(ranks[i], row.pos_team).toBe(tied ? `T-${ahead + 1}` : String(ahead + 1));
        });
        expect(ranks[0]).toMatch(/^(T-)?1$/);
        // the header tooltip no longer says the column is not ranked; off, it still does
        expect(html).toContain('the sum of this team\'s Deserved Win % over its games. Ranked highest first.');
        expect(await board(2025, 'luck_wins')).toContain('over its games. Not ranked.');
    }, 60_000);

    test('Wins: a team without the value sorts last with no rank; a season without Wins keeps every team', async () => {
        const body = bodyRows(await sorted(2104, 'paper_index_wins'), 2104);
        expect(body.length).toBe(WITH_WINS.length);
        expect(body.at(-1)!.row.team_id).toBe(WITH_WINS[0].team_id);
        const { rows } = parseTable(desktopView(await sorted(2104, 'paper_index_wins')));
        expect(rows.filter((c) => c.length === KEYS.length + 2).at(-1)![0]).toBe('N/A');
        expect(bodyRows(await sorted(2023, 'paper_index_wins'), 2023).length).toBe(payload(2023).length);
    }, 60_000);
});

test("the compact view folds a team board's notes, not a warning about its season", async () => {
    const compact = (html: string) => [...html.matchAll(/<p data-intro[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
    const on = compact(await board(2023, 'luck_wins', { ...ON, flagOverrides: { ...ON.flagOverrides, 'compact-view': true } }));
    expect(on.join(' ')).toContain('may differ from ESPN');
    expect(on.join(' ')).toContain("Deserved wins are a model's estimate of what a team's play earned");
    expect(on.join(' ')).not.toMatch(/Available Seasons|fewer than 8 games/);
    expect(compact(await board(2023, 'luck_wins', { ...ON, flagOverrides: { ...ON.flagOverrides, 'compact-view': false } }))).toEqual([]);
});
