import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { BREAKDOWN_COLUMNS, BREAKDOWNS, breakdownCell, hasBreakdowns, isLowCoverageSeason, type BreakdownRow } from '../src/utils/adjustedBreakdowns';
import { formatMetricValue } from '../src/utils/misc';

// 'cfb-adjusted-breakdowns': the team-season page's Adjusted Breakdowns table, on real 2025 rows of the
// cfb_adjusted_breakdowns release (fixtures/README.md: adjusted-breakdowns-2025.json).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(readFileSync(new URL('./fixtures/adjusted-breakdowns-2025.json', import.meta.url), 'utf8'));
const rowOf = (team: number): BreakdownRow => fixture.rows.find((r: BreakdownRow) => Number(r.team_id) === team);
const INDIANA = 84;

describe('breakdownCell on real rows', () => {
    test('every column the table reads is in the release row, and every published side is drawn', () => {
        const row = rowOf(INDIANA);
        for (const c of BREAKDOWN_COLUMNS) expect(row, c).toHaveProperty(c);
        // the table lists every (breakdown, side) the release publishes: 26 shrunk columns
        const published = Object.keys(row).filter((k) => k.endsWith('_shrunk')).map((k) => k.replace(/_shrunk$/, '')).sort();
        expect(BREAKDOWNS.flatMap((b) => b.sides.map((s) => `${b.key}_${s}`)).sort()).toEqual(published);
    });

    test('the shrunk value, its rank and plays; the tier follows a non-null _adj', () => {
        const row = rowOf(INDIANA);
        const epa = breakdownCell(row, 'epa_all', 'off')!;
        expect(epa).toEqual({ value: row.epa_all_off_shrunk, rank: row.epa_all_off_rank, plays: row.epa_all_off_n, tier: 'adjusted', adj: row.epa_all_off_adj });
        // ACC-2026-0228: the hover carries the unshrunk value, the one the page header's Adj EPA/Play prints
        expect(epa.adj).not.toBe(epa.value);
        expect(breakdownCell(row, 'epa_pass', 'off')!.adj).toBeNull();
        expect(epa.rank).toBe(6);
        expect(breakdownCell(row, 'epa_pass', 'off')!.tier).toBe('raw'); // published raw: _adj is null
        expect(breakdownCell(row, 'success_pass', 'off')!.tier).toBe('adjusted');
        expect(breakdownCell(row, 'success_pass', 'def')!.tier).toBe('raw');
    });

    test('an unrated cell, a missing row or a row rating nothing is null / no table', () => {
        const row = { ...rowOf(INDIANA), epa_q1_off_shrunk: null };
        expect(breakdownCell(row, 'epa_q1', 'off')).toBeNull();
        expect(breakdownCell(null, 'epa_all', 'off')).toBeNull();
        expect(hasBreakdowns(rowOf(INDIANA))).toBe(true);
        expect(hasBreakdowns({ team_id: 1 })).toBe(false);
        expect(hasBreakdowns(undefined)).toBe(false);
    });
});

describe('the AdjustedBreakdownsTable', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const render = async (row: BreakdownRow) => {
        const { default: Table } = await import('../src/components/team/AdjustedBreakdownsTable.astro');
        return container.renderToString(Table, { props: { row, summary: null }, locals: { league: 'cfb' } as any });
    };

    test('one row per breakdown; shrunk values with rank and tier; blank where a side is not published', async () => {
        const html = await render(rowOf(INDIANA));
        expect(html).toContain('id="adjusted-breakdowns"');
        // its own play pool, not the page's "not adjusted" sentence
        expect(html).toContain('garbage time dropped by score margin');
        expect(html).not.toContain('Not adjusted for opponent');
        const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect((body.match(/<tr/g) ?? []).length).toBe(BREAKDOWNS.length);
        expect(body).toContain('0.25'); // Indiana's shrunk offensive EPA/play, 0.249
        expect(body).toContain('#6');
        expect((body.match(/data-tier="adjusted"/g) ?? []).length).toBe(11);
        expect((body.match(/data-tier="raw"/g) ?? []).length).toBe(15);
        // explosive rate (offense only) and EPA/success (defense only) each leave one blank cell
        expect((body.match(/not published/g) ?? []).length).toBe(4);
    });

    test('each cell carries its own breakdown and side', async () => {
        const row = rowOf(INDIANA);
        const html = await render(row);
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>')).split('<tr').slice(1);
        expect(rows).toHaveLength(BREAKDOWNS.length);
        BREAKDOWNS.forEach((b, i) => {
            const cells = rows[i].split('<td').slice(2); // the label cell first
            (['off', 'def'] as const).forEach((side, j) => {
                if (!b.sides.includes(side)) return expect(cells[j]).toContain('not published');
                const v = row[`${b.key}_${side}_shrunk`];
                const shown = formatMetricValue(v, b.format);
                expect(cells[j], `${b.key} ${side}`).toContain(shown);
                expect(cells[j], `${b.key} ${side}`).toContain(`#${row[`${b.key}_${side}_rank`]}`);
            });
        });
    });

    test('a published side the team is not rated in is a dash, not a blank', async () => {
        const html = await render({ ...rowOf(INDIANA), epa_q1_off_shrunk: null });
        const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect((body.match(/Not rated: too few games in this split/g) ?? []).length).toBe(1);
        expect((body.match(/not published/g) ?? []).length).toBe(4);
        expect((body.match(/data-tier=/g) ?? []).length).toBe(25);
    });

    test("'cfb-breakdowns-raw': the hover adds the raw value, on adjusted and raw cells; off, neither the hover nor the caption moves", async () => {
        const { default: Table } = await import('../src/components/team/AdjustedBreakdownsTable.astro');
        const row = rowOf(INDIANA), off = await render(row);
        const on = await container.renderToString(Table, { props: { row, summary: null }, locals: { league: 'cfb', flagOverrides: { 'cfb-breakdowns-raw': true } } as any });
        expect(off).not.toMatch(/; [^;"]+ raw[;"]/);
        const hovers = [...on.matchAll(/<abbr class="[^"]*ms-1" title="([^"]*)"/g)].map((m) => m[1]);
        expect(hovers).toHaveLength(26);
        const cells = BREAKDOWNS.flatMap((b) => b.sides.map((s) => formatMetricValue(row[`${b.key}_${s}_raw`] as number, b.format)));
        hovers.forEach((h, i) => expect(h).toContain(`plays; ${cells[i]} raw`));
        expect(hovers[0]).toMatch(/ raw; \S+ before shrinking$/);
        // a phone has no hover: a button shows the same raw values in the cells
        expect(on).toContain('Show raw values</button>');
        expect([...on.matchAll(/data-raw hidden[^>]*>([^<]*) raw</g)].map((m) => m[1])).toEqual(cells);
        // the rest of the table is the same
        const bare = (h: string) => h.replace(/<button[^>]*id="breakdowns-raw"[\s\S]*?<\/script>/, '').replace(/<span class="d-block text-small text-muted" data-raw hidden[^>]*>[^<]*<\/span>/g, '').replaceAll(' data-flag="cfb-breakdowns-raw"', '').replace(/; [^;"]+ raw(?=[;"])/g, '').replace('Before shrinking, an adjusted value is in the hover on its A.', 'Hover A for the value before shrinking.');
        expect(bare(on)).toBe(off);
    });

    test('2004-2007 (low play-by-play coverage) are marked less reliable; 2008 on is not', async () => {
        expect([2003, 2004, 2007, 2008, 2013, 2025].map(isLowCoverageSeason)).toEqual([false, true, true, false, false, false]);
        expect(isLowCoverageSeason('2005')).toBe(true); // a string season from the API
        expect(isLowCoverageSeason(undefined)).toBe(false);
        // the season is read from the row itself; the 2025 row with its season relabelled stands in for an early one
        const badge = />less reliable<\/span>/g;
        for (const season of [2004, 2007]) {
            const html = await render({ ...rowOf(INDIANA), season });
            expect((html.match(badge) ?? []).length, String(season)).toBe(1);
            expect(html).toContain('67-90% of FBS vs FBS games');
            expect(html).toContain('covers only part of this season');
        }
        for (const season of [2008, 2010, 2025]) {
            const html = await render({ ...rowOf(INDIANA), season });
            expect(html, String(season)).not.toMatch(badge);
            expect(html).not.toContain('covers only part of this season');
        }
    });
});

const seen: string[] = [];
let respond: () => Response = () => new Response(JSON.stringify({ data: [rowOf(INDIANA)], next: null }), { status: 200 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        return respond();
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});
beforeEach(() => {
    seen.length = 0;
    respond = () => new Response(JSON.stringify({ data: [rowOf(INDIANA)], next: null }), { status: 200 });
});

describe('retrieveTeamAdjustedBreakdowns', () => {
    test('one team-season URL with the table columns', async () => {
        const { retrieveTeamAdjustedBreakdowns } = await import('../src/resources/sdv');
        expect(await retrieveTeamAdjustedBreakdowns(2025, INDIANA, 'cfb')).toEqual([rowOf(INDIANA)]);
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/cfb/adjusted_breakdowns');
        expect(u.searchParams.get('season')).toBe('2025');
        expect(u.searchParams.get('team_id')).toBe(String(INDIANA));
        expect(u.searchParams.get('select')?.split(',')).toEqual(BREAKDOWN_COLUMNS);
    });

    test('the raw values are asked for only when wanted', async () => {
        const { retrieveTeamAdjustedBreakdowns } = await import('../src/resources/sdv');
        await retrieveTeamAdjustedBreakdowns(2022, INDIANA, 'cfb', true);
        const select = new URL(seen[0]).searchParams.get('select')!.split(',');
        expect(select.filter((c) => !c.endsWith('_raw'))).toEqual(BREAKDOWN_COLUMNS);
        expect(select).toHaveLength(BREAKDOWN_COLUMNS.length + 26);
    });

    test('an unrated team is []; a failed read or a body without a data array is null; a league with no release makes no read', async () => {
        const { retrieveTeamAdjustedBreakdowns } = await import('../src/resources/sdv');
        respond = () => new Response(JSON.stringify({ data: [], next: null }), { status: 200 });
        expect(await retrieveTeamAdjustedBreakdowns(2025, 1, 'cfb')).toEqual([]);
        respond = () => new Response('oops', { status: 500 });
        expect(await retrieveTeamAdjustedBreakdowns(2024, 61, 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ error: 'no table' }), { status: 200 });
        expect(await retrieveTeamAdjustedBreakdowns(2023, 61, 'cfb')).toBeNull();
        seen.length = 0;
        expect(await retrieveTeamAdjustedBreakdowns(2025, 14, 'nba')).toBeNull();
        expect(seen).toEqual([]);
    });
});
