import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { BREAKDOWN_COLUMNS, breakdownCell, breakdownColumns, breakdownsFirstSeason, breakdownsOf, hasBreakdowns, type BreakdownRow } from '../src/utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS, phaseCell, phasesOf, specialTeamsFirstSeason, type SpecialTeamsRow } from '../src/utils/specialTeamsPhase';
import { formatMetricValue } from '../src/utils/misc';

// ACC-2026-0362 on the NFL team-season page: 'nfl-team-breakdowns' and 'nfl-special-teams-phase', on real rows of the
// nfl_adjusted_breakdowns and nfl_special_teams_phase releases (fixtures/README.md).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')).rows;
const breakdowns: BreakdownRow[] = load('nfl-adjusted-breakdowns');
const teams: SpecialTeamsRow[] = load('nfl-special-teams-phase');
const KC = 12;
const rowOf = <T extends { season?: number; team_id: string | number }>(rows: T[], season = 2025, team = KC): T => rows.find((r) => r.season === season && r.team_id === team)!;
const bodyOf = (html: string) => html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));

describe('the NFL lists against the release', () => {
    test('every column read is published, every published side is drawn, and nothing is adjusted', () => {
        for (const row of breakdowns) {
            for (const c of breakdownColumns('nfl')) expect(row, c).toHaveProperty(c);
            const published = Object.keys(row).filter((k) => k.endsWith('_shrunk')).map((k) => k.replace(/_shrunk$/, '')).sort();
            expect(published).toHaveLength(17);
            expect(breakdownsOf('nfl').flatMap((b) => b.sides.map((s) => `${b.key}_${s}`)).sort()).toEqual(published);
            for (const p of published) expect(row[`${p}_adj`], p).toBeNull();
        }
        // the college list is its own, and is what the college read still asks for
        expect(breakdownColumns('cfb')).toEqual(BREAKDOWN_COLUMNS);
        expect(breakdownsOf('cfb')).not.toBe(breakdownsOf('nfl'));
    });

    test('special teams: the same columns and phases, kickoffs and kick returns marked; both releases start in 1999', () => {
        for (const row of teams) for (const c of SPECIAL_TEAMS_COLUMNS) expect(row, c).toHaveProperty(c);
        expect(phasesOf('nfl').filter((p) => p.noisy).map((p) => p.key)).toEqual(['kickoff', 'kick_return']);
        expect(phasesOf('cfb').filter((p) => p.noisy).map((p) => p.key)).toEqual(['kick_return']);
        expect([breakdownsFirstSeason('nfl'), specialTeamsFirstSeason('nfl')]).toEqual([1999, 1999]);
        expect([breakdownsFirstSeason('cfb'), specialTeamsFirstSeason('cfb')]).toEqual([2004, 2014]);
    });

    test('the per-kick edge is the level less one league mean per phase and season', () => {
        for (const p of phasesOf('nfl')) {
            const means = teams.filter((r) => r.season === 2025).map((r) => phaseCell(r, p.key)!).map((c) => c.value - c.perKick!);
            expect(means).toHaveLength(3);
            for (const m of means) expect(m, p.key).toBeCloseTo(means[0], 9);
        }
    });
});

describe('the tables on an NFL page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const breakdownTable = async (row: BreakdownRow) => {
        const { default: Table } = await import('../src/components/team/AdjustedBreakdownsTable.astro');
        return container.renderToString(Table, { props: { row, summary: null }, locals: { league: 'nfl' } as any });
    };
    const specialTeamsTable = async (row: SpecialTeamsRow) => {
        const { default: Table } = await import('../src/components/team/SpecialTeamsPhaseTable.astro');
        return container.renderToString(Table, { props: { row, summary: null }, locals: { league: 'nfl' } as any });
    };

    test('Team Breakdowns: Kansas City 2025, each value and rank under its own side; no college words, no A / R mark', async () => {
        const row = rowOf(breakdowns);
        const html = await breakdownTable(row);
        expect(html).toContain('id="team-breakdowns"');
        expect(html).toContain('Team Breakdowns');
        expect(html).toContain('not adjusted for opponent');
        for (const word of ['Adjusted Breakdowns', 'FBS', 'national', 'postseason', '>A</abbr>', '>R</abbr>', 'less reliable']) expect(html, word).not.toContain(word);
        const rows = bodyOf(html).split('<tr').slice(1);
        expect(rows).toHaveLength(breakdownsOf('nfl').length);
        breakdownsOf('nfl').forEach((b, i) => {
            const cells = rows[i].split('<td').slice(2);
            (['off', 'def'] as const).forEach((side, j) => {
                if (!b.sides.includes(side)) return expect(cells[j], `${b.key} ${side}`).toContain('not published');
                expect(cells[j], `${b.key} ${side}`).toContain(formatMetricValue(row[`${b.key}_${side}_shrunk`] as number, b.format));
                expect(cells[j], `${b.key} ${side}`).toContain(`#${row[`${b.key}_${side}_rank`]}`);
                expect(cells[j], `${b.key} ${side}`).toContain(`title="${row[`${b.key}_${side}_n`]} plays"`);
            });
        });
        // literal cells: offense 0.03 EPA/play #12, defense #13, rushing #5
        expect(rows[0]).toMatch(/0\.03\s*<span[^>]*> #12<\/span>/);
        expect(rows[0]).toMatch(/> #13<\/span>/);
        expect(rows[2]).toMatch(/0\.03\s*<span[^>]*> #5<\/span>/);
        expect(breakdownCell(row, 'epa_all', 'off')!.tier).toBe('raw');
    });

    test('2004-2007 is not marked less reliable in the NFL: that is the college play-by-play', async () => {
        expect(await breakdownTable({ ...rowOf(breakdowns), season: 2005 })).not.toContain('less reliable');
    });

    test('1999 (null division, 31 teams) draws', async () => {
        expect(rowOf(breakdowns, 1999).division).toBeNull();
        expect(hasBreakdowns(rowOf(breakdowns, 1999), 'nfl')).toBe(true);
        expect(bodyOf(await breakdownTable(rowOf(breakdowns, 1999))).match(/data-tier=/g)).toHaveLength(17);
    });

    test('Special Teams: Kansas City 2025, kickoffs and kick returns marked noisier, no college words', async () => {
        const html = await specialTeamsTable(rowOf(teams));
        expect(html).toContain('Regular-season games, garbage time dropped by score margin.');
        expect(html).toMatch(/Kickoffs and kick returns are marked (&quot;|&#34;|")noisier/);
        for (const word of ['FBS', 'postseason', 'the one phase']) expect(html, word).not.toContain(word);
        const rows = bodyOf(html).split('<tr').slice(1);
        expect(rows.map((r) => r.includes('>noisier</span>'))).toEqual([false, true, false, true, false, false]);
        // literal cells: punting -0.01 a game #20, kickoffs +0.12 #7, total +0.02 #19, field goals +3.2% #17 on 37
        expect(rows[0]).toContain('-0.01');
        expect(rows[0]).toMatch(/> #20<\/span>/);
        expect(rows[1]).toContain('+0.12');
        expect(rows[1]).toMatch(/> #7<\/span>/);
        expect(rows[4]).toContain('+0.02');
        expect(rows[4]).toMatch(/> #19<\/span>/);
        expect(rows[5]).toContain('+3.2%');
        expect(rows[5]).toMatch(/> #17<\/span>/);
        expect(rows[5]).toContain('(37 att)');
    });
});

const seen: string[] = [];
let respond: () => Response;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const u = String(url);
        if (u.endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        if (!/\/(adjusted_breakdowns|special_teams_phase)\?/.test(u)) return new Response('{"data":[]}', { status: 200 });
        seen.push(u);
        return respond();
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Kansas City', name: 'Chiefs', abbreviation: 'KC', color: 'e31837', alternateColor: 'ffb612' }),
}));
const ok = (data: unknown) => () => new Response(JSON.stringify({ data, next: null }), { status: 200 });
beforeEach(() => { seen.length = 0; respond = ok([rowOf(breakdowns)]); });

describe('the NFL reads', () => {
    test("one nfl/ URL each, with the NFL release's columns; [] for an unrated team, null for a failure", async () => {
        const { retrieveTeamAdjustedBreakdowns, retrieveTeamSpecialTeamsPhase } = await import('../src/resources/sdv');
        expect(await retrieveTeamAdjustedBreakdowns(2025, KC, 'nfl')).toEqual([rowOf(breakdowns)]);
        respond = ok([rowOf(teams)]);
        expect(await retrieveTeamSpecialTeamsPhase(2025, KC, 'nfl')).toEqual([rowOf(teams)]);
        const [b, s] = seen.map((u) => new URL(u));
        expect(seen).toHaveLength(2);
        expect(b.origin + b.pathname).toBe('https://data.sportsdataverse.org/v1/nfl/adjusted_breakdowns');
        expect(b.searchParams.get('select')?.split(',')).toEqual(breakdownColumns('nfl'));
        expect(s.origin + s.pathname).toBe('https://data.sportsdataverse.org/v1/nfl/special_teams_phase');
        expect(s.searchParams.get('select')?.split(',')).toEqual(SPECIAL_TEAMS_COLUMNS);
        for (const u of [b, s]) expect([u.searchParams.get('season'), u.searchParams.get('team_id')]).toEqual(['2025', '12']);
        respond = ok([]);
        expect(await retrieveTeamAdjustedBreakdowns(2025, 99, 'nfl')).toEqual([]);
        respond = ok([rowOf(breakdowns)]);
        expect(await retrieveTeamAdjustedBreakdowns(2025, 23, 'nfl')).toBeNull();
        respond = ok([rowOf(teams), rowOf(teams)]);
        expect(await retrieveTeamSpecialTeamsPhase(2025, KC, 'nfl')).toBeNull();
        respond = ok([rowOf(teams)]);
        expect(await retrieveTeamSpecialTeamsPhase(1999, KC, 'nfl')).toBeNull();
        // the table is not served until sdv-db's snapshot PR deploys: a 404 is a failure, never an empty panel
        respond = () => new Response('{"detail":"Not Found"}', { status: 404 });
        expect(await retrieveTeamAdjustedBreakdowns(2024, KC, 'nfl')).toBeNull();
        expect(await retrieveTeamSpecialTeamsPhase(2024, KC, 'nfl')).toBeNull();
    });
});

describe('loadSeasonTeam behind the two NFL flags', () => {
    const astro = (flags: Record<string, boolean>, year = '2025') => ({
        params: { year, id: '12' }, locals: { league: 'nfl', flagOverrides: { 'nfl-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false, ...flags } } as any,
        url: new URL(`https://gameonpaper.com/nfl/year/${year}/team/12`), cache: { set: () => {} },
    }) as any;
    const tables = () => seen.map((u) => new URL(u).pathname.split('/').pop()).sort();

    test("each flag makes its own read, from 1999; the college flags make none", async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const b: any = await loadSeasonTeam(astro({ 'nfl-team-breakdowns': true, 'nfl-special-teams-phase': false }), 'nfl');
        expect(tables()).toEqual(['adjusted_breakdowns']);
        expect(b.breakdowns).toHaveLength(1);
        expect(b.specialTeams).toBeNull();
        seen.length = 0;
        respond = ok([rowOf(teams)]);
        const s: any = await loadSeasonTeam(astro({ 'nfl-team-breakdowns': false, 'nfl-special-teams-phase': true }), 'nfl');
        expect(tables()).toEqual(['special_teams_phase']);
        expect(s.specialTeams).toHaveLength(1);
        seen.length = 0;
        await loadSeasonTeam(astro({ 'nfl-team-breakdowns': true, 'nfl-special-teams-phase': true }, '1998'), 'nfl');
        await loadSeasonTeam(astro({ 'nfl-team-breakdowns': false, 'nfl-special-teams-phase': false, 'cfb-adjusted-breakdowns': true, 'cfb-special-teams-phase': true }), 'nfl');
        expect(seen).toEqual([]);
    });
});

describe('the NFL team page', () => {
    test("on: both panels under their own data-flag; off: neither", async () => {
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        const { loadRenderers } = await import('astro:container');
        const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
        const { default: Page } = await import('../src/components/routes/SeasonTeamRoute.astro');
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const render = async (on: boolean, served = true) => {
            const flagOverrides = { 'nfl-team-breakdowns': on, 'nfl-special-teams-phase': on, 'nfl-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false };
            const locals = { league: 'nfl', flagOverrides } as any;
            const url = 'https://gameonpaper.com/nfl/year/2025/team/12';
            respond = () => (served ? new Response(JSON.stringify({ data: [{ ...rowOf(breakdowns), ...rowOf(teams) }], next: null }), { status: 200 })
                : new Response('{"detail":"Not Found"}', { status: 404 }));
            const props: any = await loadSeasonTeam({ params: { year: '2025', id: '12' }, locals, url: new URL(url), cache: { set: () => {} } } as any, 'nfl');
            return container.renderToString(Page, { props, params: { year: '2025', id: '12' }, locals, request: new Request(url) });
        };
        const on = await render(true);
        expect(on).toMatch(/data-flag="nfl-team-breakdowns"[\s\S]*id="team-breakdowns"/);
        expect(on).toMatch(/data-flag="nfl-special-teams-phase"[\s\S]*id="special-teams-phase"/);
        const off = await render(false);
        for (const s of ['nfl-team-breakdowns', 'nfl-special-teams-phase', 'id="team-breakdowns"', 'id="special-teams-phase"']) expect(off, s).not.toContain(s);
        // on, before the Data API serves the tables (404): the page draws, without either panel
        const unserved = await render(true, false);
        expect(unserved).toContain('Kansas City');
        for (const s of ['id="team-breakdowns"', 'id="special-teams-phase"']) expect(unserved, s).not.toContain(s);
    });
});
