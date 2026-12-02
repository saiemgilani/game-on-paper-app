/**
 * TFD-2g, the 'cfb-defense-vs-position' board (/year/<y>/teams/position-defense), rendered from real Data API rows
 * (fixtures/README.md, cfb-defense-vs-position): the read is mocked at the fetch, so the page's own pivot of
 * cfb.defense_vs_position (one row per defense and position group -> one row per defense) runs. Every cell equals its
 * payload row's value for that group, and every column sorts in the order of the producer's own `_pct` for it.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_METRIC_FORMATTING_VALUES, METRIC_GLOSSARY_TERMS } from '../src/utils/constants';
import { formatRank, roundNumber } from '../src/utils/misc';
import { pivotDefenseVsPosition } from '../src/resources/sdv';
import { generateGlossaryItems } from '../src/resources/glossary';
import { metricHelp } from '../src/utils/metricHelp';
import { parseTable } from './helpers/tables';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-defense-vs-position.json.gz', import.meta.url))).toString());
const CATEGORY = 'position-defense';
const FLAG = 'cfb-defense-vs-position';
const KEYS = Object.keys(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]);
// 'wr_yards_per_target_allowed' -> ['WR', 'yards_per_target_allowed']
const split = (key: string) => [key.slice(0, 2).toUpperCase(), key.slice(3)];

const reads: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        reads.push(String(url));
        const u = new URL(String(url));
        const data = u.pathname.endsWith('/defense_vs_position') ? fx[u.searchParams.get('season') ?? ''] ?? [] : [];
        return new Response(JSON.stringify({ data, count: data.length }), { status: 200 });
    },
}));
const stampTables: string[] = [];
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    sdvIngestStamp: async (_league: string, table: string) => { stampTables.push(table); return undefined; },
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const ON = { league: 'cfb', flagOverrides: { [FLAG]: true } } as any;
const desktopView = (html: string) => html.replace(/<t([hd])\b[^>]*class="[^"]*\bd-md-none\b[^"]*"[^>]*>[\s\S]*?<\/t\1>/g, '');

async function board(season: number, metric: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: CATEGORY, metric },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/${CATEGORY}?sort=${metric}`),
        locals: ON,
    });
}

// the payload row for a defense and a column's position group
const cell = (season: number, teamId: number, key: string) => {
    const [group, metric] = split(key);
    const r = fx[season].find((x: any) => x.team_id === teamId && x.position_group === group);
    return r ? { value: r[metric], pct: r[`${metric}_pct`] } : undefined;
};

// the body rows of a rendered board, each with its defense's team id (from the logo)
function bodyRows(html: string): { cells: string[]; id: number }[] {
    const { rows, rowHtml } = parseTable(desktopView(html));
    return rows.flatMap((cells, i) => cells.length === KEYS.length + 2 ? [{ cells, id: Number(rowHtml[i].match(/team-logo-(\d+)/)?.[1]) }] : []);
}

const teams = (season: number) => new Set(fx[season].map((r: any) => r.team_id)).size;

for (const season of [2025, 2026]) {
    describe(`${season} defense-vs-position board`, () => {
        test('every FBS defense renders once, and every cell is its group\'s payload value', async () => {
            const html = await board(season, 'qb_epa_per_play_allowed');
            const { headers } = parseTable(desktopView(html));
            expect(headers.slice(2).map((h) => h.trim())).toEqual(Object.values(SDV_TEAM_METRIC_CATEGORIES[CATEGORY]));
            const body = bodyRows(html);
            expect(body.length).toBe(teams(season));
            expect(new Set(body.map((b) => b.id)).size).toBe(body.length);
            for (const { cells, id } of body) {
                KEYS.forEach((k, i) => {
                    const [mult, p10, fixed] = SDV_TEAM_METRIC_FORMATTING_VALUES[CATEGORY][k];
                    const src = cell(season, id, k);
                    expect(src?.value, `${k} / ${cells[1]}`).toBeDefined();
                    expect(src?.value, `${k} / ${cells[1]}`).not.toBeNull();
                    const want = roundNumber(src!.value * mult, p10, fixed) + (k.includes('success_rate') ? '%' : '');
                    expect(cells[2 + i], `${k} / ${cells[1]}`).toBe(want);
                });
            }
        }, 60_000);

        for (const key of KEYS) {
            test(`sorted by ${key}: least allowed first, in the order of the producer's _pct`, async () => {
                const body = bodyRows(await board(season, key));
                expect(body.length).toBe(teams(season));
                const pcts = body.map(({ id }) => cell(season, id, key)!.pct);
                const values = body.map(({ id }) => cell(season, id, key)!.value);
                expect(pcts[0]).toBe(Math.max(...pcts));
                for (let i = 1; i < body.length; i++) {
                    expect(pcts[i], `${key} row ${i}`).toBeLessThanOrEqual(pcts[i - 1]);
                    expect(values[i], `${key} row ${i}`).toBeGreaterThanOrEqual(values[i - 1]);
                }
                // the Rk column: one more than the defenses with a higher _pct, ties at their average rank (T-)
                const ranks = parseTable(desktopView(await board(season, key))).rows.filter((c) => c.length === KEYS.length + 2).map((c) => c[0].trim());
                ranks.forEach((r, i) => expect(r, `${key} row ${i}`).toBe(formatRank(1 + pcts.filter((p) => p > pcts[i]).length + (pcts.filter((p) => p === pcts[i]).length - 1) / 2)));
                expect(ranks[0]).toMatch(/^(T-)?1$/);
            }, 60_000);
        }
    });
}

// a partial season: one defense that never faced a TE, one under 3 games against RBs, two tied on QB EPA, and a
// season whose every _pct is still null (the first weeks: nobody has 3 games against any group yet)
const row = (team_id: number, position_group: string, v: number, pct: number | null) => ({
    team_id, pos_team: `Team ${team_id}`, conference: 'SEC', position_group,
    epa_per_play_allowed: v, epa_per_play_allowed_pct: pct, success_rate_allowed: 0.4, success_rate_allowed_pct: pct,
    rush_yards_per_carry_allowed: position_group === 'RB' ? 4 : null, rush_yards_per_carry_allowed_pct: position_group === 'RB' ? pct : null,
    yards_per_target_allowed: ['WR', 'TE'].includes(position_group) ? 7 : null, yards_per_target_allowed_pct: ['WR', 'TE'].includes(position_group) ? pct : null,
});
const PARTIAL = [
    ...['QB', 'RB', 'WR', 'TE'].map((g) => row(1, g, 0.1, 80)),
    ...['QB', 'RB', 'WR'].map((g) => row(2, g, 0.1, 80)), // no TE row
    row(3, 'QB', 0.3, 10), row(3, 'RB', 0.0, null), row(3, 'WR', 0.2, 50), row(3, 'TE', 0.2, 50),
];

describe('pivot and partial seasons', () => {
    test('pivot: a missing group has no value or rank, a null _pct no rank, ties their average rank', () => {
        const byId = new Map(pivotDefenseVsPosition(PARTIAL).map((t: any) => [t.team_id, t]));
        expect(byId.size).toBe(3);
        expect(byId.get(2)!.te_epa_per_play_allowed).toBeUndefined();
        expect(byId.get(2)!.te_epa_per_play_allowed_rank).toBeUndefined();
        expect(byId.get(3)!.rb_epa_per_play_allowed).toBe(0.0);
        expect(byId.get(3)!.rb_epa_per_play_allowed_rank).toBeUndefined();
        expect([1, 2, 3].map((id) => (byId.get(id) as any).qb_epa_per_play_allowed_rank)).toEqual([1.5, 1.5, 3]);
        expect(formatRank(1.5)).toBe('T-1');
        expect((byId.get(3) as any).rb_rush_yards_per_carry_allowed_rank).toBeUndefined();
        expect((byId.get(1) as any).rb_rush_yards_per_carry_allowed_rank).toBe(1.5);
    });

    test('render: "-" for a group never faced, and a defense under 3 games leaves only that column\'s sort', async () => {
        fx[2030] = PARTIAL;
        try {
            const byQb = bodyRows(await board(2030, 'qb_epa_per_play_allowed'));
            expect(byQb.map((b) => b.id)).toEqual([1, 2, 3]);
            const te = 2 + KEYS.indexOf('te_epa_per_play_allowed');
            expect(byQb.find((b) => b.id === 2)!.cells[te]).toBe('-');
            expect(byQb.flatMap((b) => b.cells).join('|')).not.toMatch(/NaN/);
            expect((await board(2030, 'qb_epa_per_play_allowed'))).not.toMatch(/class="[^"]*\bnull\b[^"]*"[^>]*>-</);
            // sorted by RB EPA, team 3 (2 games against RBs) is left out; team 2 (no TE row) by TE EPA likewise
            expect(bodyRows(await board(2030, 'rb_epa_per_play_allowed')).map((b) => b.id)).toEqual([1, 2]);
            expect(bodyRows(await board(2030, 'te_epa_per_play_allowed')).map((b) => b.id)).toEqual([1, 3]);
        } finally { delete fx[2030]; }
    }, 60_000);

    test('render: a season with no qualifier yet says so instead of an empty table', async () => {
        fx[2031] = PARTIAL.map((r) => ({ ...r, epa_per_play_allowed_pct: null, success_rate_allowed_pct: null, rush_yards_per_carry_allowed_pct: null, yards_per_target_allowed_pct: null }));
        try {
            const html = await board(2031, 'qb_epa_per_play_allowed');
            expect(bodyRows(html)).toEqual([]);
            expect(html).toContain('No defense has faced this position group in 3 games yet this season.');
            expect(await board(2026, 'qb_epa_per_play_allowed')).not.toContain('No defense has faced');
            // an empty or failed read is not "nobody qualifies yet": the note needs rows to speak about
            expect(await board(2032, 'qb_epa_per_play_allowed')).not.toContain('No defense has faced');
            // nor is a ?sort= that is not a column (every row drops, but defenses do qualify)
            expect(await board(2026, 'not_a_column')).not.toContain('No defense has faced');
        } finally { delete fx[2031]; }
    }, 60_000);
});

describe('the read', () => {
    test('one request to cfb.defense_vs_position, FBS rows only, the board\'s columns only', async () => {
        reads.length = 0;
        await board(2026, 'wr_epa_per_play_allowed');
        const dvp = reads.filter((u) => u.includes('/defense_vs_position'));
        expect(dvp).toHaveLength(1);
        const q = new URL(dvp[0]).searchParams;
        expect(q.get('season')).toBe('2026');
        expect(q.get('division')).toBe('fbs');
        expect(q.get('select')!.split(',').sort()).toEqual(Object.keys(fx[2026][0]).sort());
        expect(reads.filter((u) => u.includes('/team_summaries'))).toEqual([]);
    }, 60_000);

    test('the h3 is the short title (the long one wraps once the heading font loads: phone CLS)', async () => {
        expect((await board(2026, 'qb_epa_per_play_allowed')).match(/<h3[^>]*>([^<]*)<\/h3>/)![1]).toBe('2026 Position Defense');
    }, 60_000);

    test('the metric select lists every column, in one "Allowed" group', async () => {
        const select = (await board(2026, 'qb_epa_per_play_allowed')).match(/aria-label="Metric"[\s\S]*?<\/select>/)![0];
        expect(select.match(/<optgroup label="[^"]*"/g)).toEqual(['<optgroup label="Allowed"']);
        expect([...select.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]).filter((v) => v !== '-1')).toEqual(KEYS);
    }, 60_000);
});

describe('flag gating', () => {
    test('the category select offers the board only with the flag on (public, so an anonymous viewer gets it), and only for the college', async () => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        const render = (locals: any) => container.renderToString(Page, {
            props: { season: 2025, category: 'differential', metric: 'net_adj_epa' },
            request: new Request('https://gameonpaper.com/year/2025/teams/differential'),
            locals,
        });
        expect(await render(ON)).toContain(`value="${CATEGORY}"`);
        expect(await render({ league: 'cfb' })).toContain(`value="${CATEGORY}"`);
        reads.length = 0;
        stampTables.length = 0;
        expect(await render({ league: 'cfb', flagOverrides: { [FLAG]: false } })).not.toContain(CATEGORY);
        expect(stampTables).toContain('team_summaries');
        // flag off: no read of the table, and the page's stamp stays team_summaries'
        expect(reads.filter((u) => u.includes('defense_vs_position'))).toEqual([]);
        expect(stampTables).not.toContain('defense_vs_position');
        expect(await render({ league: 'nfl', flagOverrides: { [FLAG]: true } })).not.toContain(CATEGORY);
    }, 60_000);

    test('the board\'s season select starts at 2014; the other boards keep every season', async () => {
        const seasonsIn = (html: string) => [...html.match(/aria-label="Season"[\s\S]*?<\/select>/)![0].matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
        const own = seasonsIn(await board(2026, 'qb_epa_per_play_allowed'));
        expect(own[0] === 2014 || own[own.length - 1] === 2014).toBe(true);
        expect(own.every((s) => s >= 2014)).toBe(true);
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        const net = seasonsIn(await container.renderToString(Page, {
            props: { season: 2025, category: 'differential', metric: 'net_adj_epa' },
            request: new Request('https://gameonpaper.com/year/2025/teams/differential'),
            locals: ON,
        }));
        expect(Math.min(...net)).toBeLessThan(2014);
    }, 60_000);

    test('the route is a 404 with the flag off, before 2014 and for the NFL, and resolves with it on (public, so for an anonymous viewer too)', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const astro = (year: string, locals: any) => ({ params: { year, category: CATEGORY }, url: new URL(`https://gameonpaper.com/year/${year}/teams/${CATEGORY}`), locals }) as any;
        expect(prepareTeamCategory(astro('2025', {}), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'qb_epa_per_play_allowed' });
        expect(prepareTeamCategory(astro('2025', { flagOverrides: { [FLAG]: false } }), 'cfb')).toEqual({ notFound: true });
        expect(prepareTeamCategory(astro('2025', { flagOverrides: { [FLAG]: true } }), 'cfb')).toEqual({ season: 2025, category: CATEGORY, metric: 'qb_epa_per_play_allowed' });
        expect(prepareTeamCategory(astro('2014', { flagOverrides: { [FLAG]: true } }), 'cfb')).toEqual({ season: 2014, category: CATEGORY, metric: 'qb_epa_per_play_allowed' });
        expect(prepareTeamCategory(astro('2013', { flagOverrides: { [FLAG]: true } }), 'cfb')).toEqual({ notFound: true });
        expect(prepareTeamCategory(astro('2025', { flagOverrides: { [FLAG]: true } }), 'nfl')).toEqual({ notFound: true });
    });

    test('the glossary pattern matches no column outside this board, so no other board gains a help button', async () => {
        const { SDV_PLAYER_METRIC_CATEGORIES } = await import('../src/utils/constants');
        const added = METRIC_GLOSSARY_TERMS.filter(([, n]) => n === 'Defense vs position').map(([re]) => re);
        expect(added).toHaveLength(1);
        const others = [
            ...Object.entries(SDV_TEAM_METRIC_CATEGORIES).filter(([c]) => c !== CATEGORY).flatMap(([, cols]) => Object.keys(cols)),
            ...Object.values(SDV_PLAYER_METRIC_CATEGORIES).flatMap((cols) => Object.keys(cols)),
        ];
        expect(others.length).toBeGreaterThan(50);
        expect(others.filter((k) => added.some((re) => re.test(k)))).toEqual([]);
    });

    test('the flag is public: the glossary carries the term; every column\'s help popover has it and links to it', () => {
        const terms = (g: ReturnType<typeof generateGlossaryItems>) => [...g.values()].flat().map((t) => t.term);
        expect(terms(generateGlossaryItems())).toContain('Defense vs position');
        expect(terms(generateGlossaryItems(true))).toContain('Defense vs position');
        for (const k of KEYS) expect(metricHelp(k)?.term, k).toBe('Defense vs position');
        // the flag is 'on', so the prerendered /glossary has the anchor and the popover links to it
        for (const k of KEYS) expect(metricHelp(k)?.href, k).toMatch(/^\/glossary\/#/);
    });
});
