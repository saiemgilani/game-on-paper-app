import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test, vi } from 'vitest';
import { checkSample } from '../scripts/lib/evidence-samples.mjs';
import { ledgerColumns } from '../src/utils/collegeLedger.mjs';
import { retrieveCfbPlayerWar } from '../src/resources/playerWar';
import { retrieveTeamAdjustedBreakdowns, retrieveTeamSpecialTeamsPhase } from '../src/resources/sdv/teamPanels';
import { SDVRequestError } from '../src/resources/sdv/response';
import { breakdownColumns } from '../src/utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../src/utils/specialTeamsColumns';
import { retrieveScheduleEffect } from '../src/resources/bballScheduleEffect';

const processor = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/python', () => ({ requestProcessor: processor }));
const api = vi.hoisted(() => vi.fn());
const response = vi.hoisted(() => vi.fn());
vi.mock('../src/utils/telemetry', async orig => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => String(url).endsWith('/v1/meta') ? Response.json({}) : response(String(url)),
}));
vi.mock('../src/resources/sdv', async orig => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    return { ...real, retrieveRowsFrom: (...args: Parameters<typeof real.retrieveRowsFrom>) =>
        args[1] === 'team_adjustment_ledger' ? api(...args) : real.retrieveRowsFrom(...args) };
});
const serve = (data: unknown[], change = {}) => response.mockImplementation(() =>
    Response.json({ data, count: data.length, next: null, ...change }));
const fail = (table: string, status: number) => response.mockImplementation(() =>
    Response.json({ detail: 'unknown table ' + table }, { status }));
const absent = (table: string, status = 404) =>
    new SDVRequestError(status, table, JSON.stringify({ detail: 'unknown table ' + table }));
const sample = (file: string) => JSON.parse(readFileSync(new URL('./fixtures/' + file + '.json', import.meta.url), 'utf8'));
beforeEach(() => { processor.mockReset(); api.mockReset(); response.mockReset(); });

test.each([
    ['adjusted_breakdowns', 'nfl-adjusted-breakdowns', breakdownColumns('nfl'), retrieveTeamAdjustedBreakdowns],
    ['special_teams_phase', 'nfl-special-teams-phase', SPECIAL_TEAMS_COLUMNS, retrieveTeamSpecialTeamsPhase],
] as const)('%s validates the Chiefs row and never retries a failed table via the processor', async (table, file, columns, load) => {
    const row = sample(file).rows[0];
    const read = () => load(2025, 12, 'nfl');
    serve([row]);
    expect(await read()).toEqual([row]);
    expect(response).toHaveBeenCalledWith(expect.stringContaining('/nfl/' + table + '?'));
    serve([]);
    expect(await read()).toEqual([]);
    for (const invalid of [[row, row], [{ ...row, team_id: 23 }], [{ ...row, [columns.at(-1)!]: 'bad' }]]) {
        serve(invalid);
        expect(await read()).toBeNull();
    }
    for (const status of [404, 403, 503, 504]) {
        fail('nfl.' + table, status);
        expect(await read()).toBeNull();
    }
    expect(processor).not.toHaveBeenCalled();
});

test('college WAR distinguishes unrated players from missing tables and failed reads', async () => {
    const row = sample('cfb-player-war').data[0];
    const read = () => retrieveCfbPlayerWar(row.season, row.player_id);
    serve([row]);
    expect(await read()).toEqual([row]);
    serve([]);
    expect(await read()).toEqual([]);
    for (const change of [{ next: 'more' }, { count: 2 }, { data: [{ ...row, season: 2019 }] }]) {
        serve([row], change);
        await expect(read()).rejects.toMatchObject({ status: 502 });
    }
    for (const status of [404, 403, 503, 504]) {
        fail('cfb.player_war', status);
        await expect(read()).rejects.toMatchObject({ status });
    }
    expect(processor).not.toHaveBeenCalled();
});

test.each([['mbb', 150], ['wbb', 2579]] as const)('%s uses a whole matching season ledger only', async (league, id) => {
    const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-adjustment-ledger-college.json.gz', import.meta.url))).toString());
    const rows = fixture[league].filter((r: { team_id: string, season: number }) => r.team_id === String(id) && r.season === 2025);
    const check = (data: unknown[]) => checkSample('https://example.test/', {
        read: league + '/team_adjustment_ledger', filter: { team_id: id }, season: 2025,
        columns: ledgerColumns, metrics: ['adj_em'],
    }, async () => ({ status: 200, body: { count: data.length, next: null, data } }));
    expect((await check(rows)).status).toBe('pass');
    api.mockResolvedValueOnce(rows).mockRejectedValue(absent(league + '.team_adjustment_ledger'));
    const read = () => retrieveScheduleEffect(league, 2025, id);
    const normal = await read();
    expect(normal).toMatchObject({ adjusted: rows[0].adj_em });
    expect(processor).not.toHaveBeenCalled();
    expect(await read()).toBe('pending');
    for (const status of [401, 503, 504]) {
        api.mockRejectedValueOnce(absent(league + '.team_adjustment_ledger', status));
        await expect(read()).rejects.toMatchObject({ status });
    }
    for (const invalid of [rows.slice(1), [rows[1], ...rows.slice(1)], [{ ...rows[0], team_id: '1' }, ...rows.slice(1)]]) {
        expect((await check(invalid)).status).toBe('fail');
        api.mockResolvedValueOnce(invalid);
        expect(await read()).toBe('pending');
    }
    expect(processor).not.toHaveBeenCalled();
});
