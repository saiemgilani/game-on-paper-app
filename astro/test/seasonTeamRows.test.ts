import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import fixture from './fixtures/season-team-rows.json';
// @ts-ignore -- plain .mjs helper shared with scripts/smoke-check.mjs
import { SMOKE_ROUTES } from '../scripts/lib/smoke-checks.mjs';
import { isSeasonRowId, playerHref } from '../src/utils/players';
import { renderLocals } from './helpers/renderLocals';

// Season team pages showed an empty Passing or Rushing table wherever the team had a "TEAM" row: the check on the read
// took only positive ids, and one row that fails a check rejects the table. The rows are the released ones (fixture `_source`).
type Table = 'passing' | 'rushing' | 'receiving';
const LIMITS: Record<Table, number> = { passing: 10, rushing: 20, receiving: 25 };
let edit: (rows: any[]) => any[] = (rows) => rows;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const [, league, table] = /\/v1\/(cfb|nfl)\/(passing|rushing|receiving)\?/.exec(String(url)) ?? [];
        const data = edit(structuredClone((fixture as any)[league][table]));
        return new Response(JSON.stringify({ data, count: data.length, next: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

beforeEach(() => { edit = (rows) => rows; vi.resetModules(); });

const read = async (league: 'cfb' | 'nfl', season: number, team: number, table: Table) => {
    const sdv = await import('../src/resources/sdv');
    return sdv.retrievePlayerSummaries(season, table as any, team, { sortBy: 'plays', league, limit: LIMITS[table], strict: true });
};

describe('a season team page reads every row the producer writes', () => {
    test.each<[Table, number]>([['passing', -7088], ['rushing', -7088], ['receiving', 4240380]])('Penn State 2019 %s', async (table, id) => {
        const rows = await read('cfb', 2019, 213, table);
        expect(rows).toHaveLength(fixture.cfb[table].length);
        expect(rows.map((r) => r.player_id)).toContain(id);
    });

    test('Cleveland 1999 rushing, with an nflverse placeholder id', async () => {
        const rows = await read('nfl', 1999, 5, 'rushing');
        expect(rows.map((r) => r.player_id)).toContain('XX-0000001');
    });

    test.each<[string, Record<string, unknown>]>([
        ['another team', { team_id: 194 }], ['another season', { season: 2018 }], ['no id', { player_id: null }],
        ['an NFL id', { player_id: '00-0033873' }], ['no plays', { plays: null }],
    ])('a row with %s still rejects the table', async (_name, change) => {
        edit = (rows) => [{ ...rows[0], ...change }, ...rows.slice(1)];
        await expect(read('cfb', 2019, 213, 'passing')).rejects.toThrow();
    });
});

test('both tables draw the TEAM row, and the string the deploy smoke check looks for', async () => {
    const smoke = SMOKE_ROUTES.find((r: { path: string }) => r.path === '/year/2019/team/213');
    const container = await AstroContainer.create();
    for (const [table, name] of [['passing', 'TeamPassingTable'], ['rushing', 'TeamRushingTable']] as const) {
        const { default: Table } = await import(`../src/components/team/tables/${name}.astro`);
        const html = await container.renderToString(Table, { props: { players: await read('cfb', 2019, 213, table) }, locals: renderLocals({ league: 'cfb' }) });
        expect(html, name).toContain(smoke?.expect);
        expect(html, name).toContain('<td style="text-align: left;">TEAM</td>');
        expect(html, name).not.toMatch(/NaN|undefined|Infinity/);
    }
});

test('a row id is wider than a page id: a TEAM row is never linked', () => {
    expect([-7088, '-7088', 4259592].map((id) => isSeasonRowId(id, 'cfb'))).toEqual([true, true, true]);
    expect([null, undefined, '', '-', 1.5, 'NA', '00-0033873'].map((id) => isSeasonRowId(id, 'cfb'))).toEqual(Array(7).fill(false));
    expect(['00-0033873', 'XX-0000001'].map((id) => isSeasonRowId(id, 'nfl'))).toEqual([true, true]);
    expect([null, '3139477', -7088, 'NA'].map((id) => isSeasonRowId(id, 'nfl'))).toEqual(Array(4).fill(false));
    expect(playerHref(-7088, { league: 'cfb' })).toBeNull();
    expect(playerHref('XX-0000001', { league: 'nfl' })).toBeNull();
});
