import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { PHASES, SPECIAL_TEAMS_COLUMNS, fieldGoalCell, hasSpecialTeams, phaseCell, signedRampClass, type SpecialTeamsRow } from '../src/utils/specialTeamsPhase';
import { formatMetricValue } from '../src/utils/misc';

// 'cfb-special-teams-phase': the team-season page's Special Teams table, on real 2025 rows of the
// cfb_special_teams_phase release (fixtures/README.md: special-teams-phase-2025.json).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(readFileSync(new URL('./fixtures/special-teams-phase-2025.json', import.meta.url), 'utf8'));
const rowOf = (team: number): SpecialTeamsRow => fixture.rows.find((r: SpecialTeamsRow) => Number(r.team_id) === team);
const TULANE = 2655;
const INDIANA = 84;

describe('phaseCell and fieldGoalCell on real rows', () => {
    test('every column the table reads is in the release row, and every phase is drawn', () => {
        const row = rowOf(TULANE);
        for (const c of SPECIAL_TEAMS_COLUMNS) expect(row, c).toHaveProperty(c);
        const published = Object.keys(row).filter((k) => k.endsWith('_epa_shrunk')).map((k) => k.replace(/_epa_shrunk$/, '')).sort();
        expect(PHASES.map((p) => p.key).sort()).toEqual(published);
        // kick returns are published and the only phase marked noisier
        expect(PHASES.filter((p) => p.noisy).map((p) => p.key)).toEqual(['kick_return']);
    });

    test('the shrunk value, per-game value, rank and kicks; field goals per attempt', () => {
        const row = rowOf(TULANE);
        const punt = phaseCell(row, 'punt')!;
        expect(punt).toEqual({
            value: row.punt_epa_shrunk, perKick: (row.punt_epa_per_game as number) * (row.games as number) / (row.punt_n as number),
            perGame: row.punt_epa_per_game, rank: row.punt_rank, opportunities: row.punt_n,
        });
        expect(row.st_rank).toBe(1); // Tulane: 2025's best special-teams total
        expect(phaseCell(row, 'kick_return')!.rank).toBe(2);
        expect(fieldGoalCell(row)).toEqual({ value: row.fg_moe_shrunk, rank: row.fg_rank, attempts: row.fg_att });
    });

    test('no kicks in a phase, no rated attempt, a missing row or a row rating nothing is null / no table', () => {
        // the release ranks an unrated team last: the count decides, not the rank
        const row: SpecialTeamsRow = { ...rowOf(INDIANA), kick_return_n: null, kick_return_epa_shrunk: null, fg_att: null, fg_moe_shrunk: null };
        expect(row.kick_return_rank).not.toBeNull();
        expect(phaseCell(row, 'kick_return')).toBeNull();
        expect(fieldGoalCell(row)).toBeNull();
        expect(phaseCell(null, 'punt')).toBeNull();
        expect(hasSpecialTeams(rowOf(INDIANA))).toBe(true);
        expect(hasSpecialTeams({ team_id: 1 })).toBe(false);
        // field goals alone still draw the table
        expect(hasSpecialTeams({ team_id: 1, fg_att: 3, fg_moe_shrunk: 0.01, fg_rank: 40 })).toBe(true);
        expect(hasSpecialTeams(undefined)).toBe(false);
    });

    test('Per Kick is the edge over an average unit, the same sign as Per Game (the shrunk value is a level, not an edge)', () => {
        const row = rowOf(INDIANA);
        // every rated team's level minus its per-kick edge is one league mean per phase
        for (const p of PHASES) {
            const means = fixture.rows.map((r: SpecialTeamsRow) => phaseCell(r, p.key)).filter(Boolean).map((c: any) => c.value - c.perKick);
            for (const m of means) expect(m, p.key).toBeCloseTo(means[0], 9);
        }
        // Indiana's kickoffs: -0.061 per kick as a level, better than the -0.091 average, so + per kick and + per game
        const kickoff = phaseCell(row, 'kickoff')!;
        expect(kickoff.value).toBeLessThan(0);
        expect(kickoff.perKick).toBeCloseTo(0.030, 3);
        expect(Math.sign(kickoff.perKick!)).toBe(Math.sign(kickoff.perGame!));
        // its kick returns: +0.070 per return as a level, worse than the +0.091 average, so - in both columns
        const kr = phaseCell(row, 'kick_return')!;
        expect(kr.value).toBeGreaterThan(0);
        expect(kr.perKick).toBeCloseTo(-0.022, 3);
        expect(kr.perGame).toBeLessThan(0);
        // without games the per-kick edge is unknown, not the level
        expect(phaseCell({ ...row, games: null }, 'kickoff')!.perKick).toBeNull();
    });

    test('the rank shading is dropped where it would contradict the sign', () => {
        expect(signedRampClass(1, 136, 0.2)).toBe('hulk-bg-level-9');
        expect(signedRampClass(1, 136, -0.01)).toBeNull();
        expect(signedRampClass(136, 136, -0.2)).toBe('hulk-bg-level-0');
        expect(signedRampClass(136, 136, 0.01)).toBeNull();
        expect(signedRampClass(1, 136, null)).toBeNull();
    });
});

describe('the SpecialTeamsPhaseTable', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const render = async (row: SpecialTeamsRow) => {
        const { default: Table } = await import('../src/components/team/SpecialTeamsPhaseTable.astro');
        return container.renderToString(Table, { props: { row, summary: null }, locals: { league: 'cfb' } as any });
    };
    const bodyOf = (html: string) => html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));

    test('one row per phase plus the total and field goals; kick returns visibly marked noisier', async () => {
        const html = await render(rowOf(TULANE));
        expect(html).toContain('id="special-teams-phase"');
        expect(html).toContain('garbage time dropped by score margin');
        expect(html).toMatch(/Kick returns are marked (&quot;|")noisier/);
        const body = bodyOf(html);
        expect((body.match(/<tr/g) ?? []).length).toBe(PHASES.length + 2);
        const rows = body.split('<tr').slice(1);
        expect(rows[3]).toContain('data-phase="kick_return"');
        expect(rows[3]).toContain('>noisier</span>');
        expect((body.match(/>noisier</g) ?? []).length).toBe(1);
        // literal cells: Tulane's punting 0.219 #1 (+0.72 a game), its total +1.33 #1, FG +5.1% #12 on 27 attempts
        expect(rows[0]).toMatch(/0\.22\s*<span[^>]*> #1<\/span>/);
        expect(rows[0]).toContain('+0.72');
        expect(rows[4]).toContain('+1.33');
        expect(rows[4]).toMatch(/> #1<\/span>/);
        expect(rows[5]).toContain('+5.1%');
        expect(rows[5]).toMatch(/> #12<\/span>/);
        expect(rows[5]).toContain('(27 att)');
        // rank 1 is best: the darkest end of the inverted ramp, as in the Adjusted Breakdowns table
        expect(rows[0]).toContain('hulk-bg-level-9');
    });

    test('each phase row carries its own value, rank and per-game value', async () => {
        const row = rowOf(TULANE);
        const rows = bodyOf(await render(row)).split('<tr').slice(1);
        PHASES.forEach((p, i) => {
            const cells = rows[i].split('<td').slice(1);
            expect(cells[0], p.key).toContain(formatMetricValue(phaseCell(row, p.key)!.perKick, 'num2', true));
            expect(cells[0], p.key).toContain(`#${row[`${p.key}_rank`]}`);
            expect(cells[1], p.key).toContain(formatMetricValue(row[`${p.key}_epa_per_game`], 'num2', true));
        });
        expect(rows[4]).toContain(formatMetricValue(row.st_epa_per_game, 'num2', true));
        expect(rows[5]).toContain(formatMetricValue(row.fg_moe_shrunk, 'pct', true));
        expect(rows[5]).toContain(`(${row.fg_att} att)`);
    });

    test('Indiana: both columns signed and agreeing, and no green cell carries a minus (the reviewed kickoff / kick return rows)', async () => {
        const rows = bodyOf(await render(rowOf(INDIANA))).split('<tr').slice(1);
        const kickoff = rows[1].split('<td').slice(1);
        expect(kickoff[0]).toMatch(/>\s*\+0\.03\s*<span[^>]*> #15<\/span>/);
        expect(kickoff[1]).toContain('+0.17');
        expect(kickoff[0]).toContain('-0.061 EPA per kick (average unit -0.091)');
        const kr = rows[3].split('<td').slice(1);
        expect(kr[0]).toMatch(/>\s*-0\.02\s*<span/);
        expect(kr[1]).toContain('-0.06');
        for (const tr of rows) {
            for (const td of tr.split('<td').slice(1)) {
                const level = /hulk-bg-level-(\d)/.exec(td)?.[1];
                const shown = />\s*([+-])\d/.exec(td)?.[1];
                if (level && shown) expect(Number(level) >= 6 ? '+' : '-', td).toBe(shown);
            }
        }
    });

    test('a phase with no kicks and no rated field goal are dashes, never the trailing rank', async () => {
        const row: SpecialTeamsRow = { ...rowOf(INDIANA), kick_return_n: null, kick_return_epa_shrunk: null, fg_att: null, fg_moe_shrunk: null };
        const rows = bodyOf(await render(row)).split('<tr').slice(1);
        expect(rows[3]).toContain('No kicks in this phase');
        expect(rows[3]).not.toContain(`#${row.kick_return_rank}`);
        expect(rows[5]).toContain('No rated field goal attempts');
        expect(rows[5]).not.toContain(`#${row.fg_rank}`);
    });

    test('a null total shows no rank', async () => {
        const row: SpecialTeamsRow = { ...rowOf(TULANE), st_epa_per_game: null };
        const rows = bodyOf(await render(row)).split('<tr').slice(1);
        expect(rows[4]).not.toMatch(/> #1<\/span>/);
    });
});

const seen: string[] = [];
let respond: () => Response = () => new Response(JSON.stringify({ data: [rowOf(TULANE)], next: null }), { status: 200 });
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
    respond = () => new Response(JSON.stringify({ data: [rowOf(TULANE)], next: null }), { status: 200 });
});

describe('retrieveTeamSpecialTeamsPhase', () => {
    test('one team-season URL with the table columns', async () => {
        const { retrieveTeamSpecialTeamsPhase } = await import('../src/resources/sdv');
        expect(await retrieveTeamSpecialTeamsPhase(2025, TULANE, 'cfb')).toEqual([rowOf(TULANE)]);
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/cfb/special_teams_phase');
        expect(u.searchParams.get('season')).toBe('2025');
        expect(u.searchParams.get('team_id')).toBe(String(TULANE));
        expect(u.searchParams.get('select')?.split(',')).toEqual(SPECIAL_TEAMS_COLUMNS);
    });

    test('an unrated team is []; a failed read or a body without a data array is null; a league with no release makes no read', async () => {
        const { retrieveTeamSpecialTeamsPhase } = await import('../src/resources/sdv');
        respond = () => new Response(JSON.stringify({ data: [], next: null }), { status: 200 });
        expect(await retrieveTeamSpecialTeamsPhase(2025, 1, 'cfb')).toEqual([]);
        respond = () => new Response('oops', { status: 500 });
        expect(await retrieveTeamSpecialTeamsPhase(2024, 61, 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ error: 'no table' }), { status: 200 });
        expect(await retrieveTeamSpecialTeamsPhase(2023, 61, 'cfb')).toBeNull();
        seen.length = 0;
        expect(await retrieveTeamSpecialTeamsPhase(2025, 14, 'nba')).toBeNull();
        expect(seen).toEqual([]);
    });
});
