import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test, vi } from 'vitest';
import { checkSample } from '../scripts/lib/evidence-samples.mjs';
import { ledgerColumns } from '../src/utils/collegeLedger.mjs';
import { ProcessorError } from '../src/resources/processorErrors';
import { previewRelease } from '../src/resources/sdv/previewRelease';
import { SDVRequestError } from '../src/resources/sdv/response';
import { seasonRow } from '../src/resources/sdv/footballChecks';
import { breakdownColumns } from '../src/utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../src/utils/specialTeamsColumns';
import { retrieveScheduleEffect } from '../src/resources/bballScheduleEffect';

const processor = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/python', () => ({ requestProcessor: processor }));
const api = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', () => ({ retrieveRowsFrom: api }));
const absent = (table: string, status = 404) =>
    new SDVRequestError(status, table, JSON.stringify({ detail: 'unknown table ' + table }));
const sample = (file: string) => JSON.parse(readFileSync(new URL('./fixtures/' + file + '.json', import.meta.url), 'utf8'));
const envelope = (panel: string, data: unknown[]) => ({ panel, data, count: data.length, next: null });
beforeEach(() => { processor.mockReset(); api.mockReset(); });

test.each([
    ['nfl-breakdowns', 'adjusted_breakdowns', 'nfl-adjusted-breakdowns', breakdownColumns('nfl')],
    ['nfl-phases', 'special_teams_phase', 'nfl-special-teams-phase', SPECIAL_TEAMS_COLUMNS],
] as const)('%s validates the released Chiefs panel and every required field', async (panel, table, file, columns) => {
    const row = sample(file).rows[0];
    const error = absent('nfl.' + table);
    const read = () => previewRelease(error, panel, 2025, 12, seasonRow(2025, 'team_id', 12, columns));
    processor.mockResolvedValueOnce(JSON.stringify(envelope(panel, [row])));
    expect(await read()).toEqual([row]);
    expect(processor.mock.calls[0][0]).toBe('preview-release/' + panel + '/2025/12');
    for (const invalid of [[], [row, row], [{ ...row, team_id: 23 }], [{ ...row, [columns.at(-1)!]: 'bad' }]]) {
        processor.mockResolvedValueOnce(JSON.stringify(envelope(panel, invalid)));
        await expect(read()).rejects.toBe(error);
    }
});

test('WAR is limited to its own missing table, year, player and complete response', async () => {
    const row = sample('cfb-player-war').data[0];
    const error = absent('cfb.player_war');
    const read = (e = error, id = row.player_id) => previewRelease(e, 'cfb-war', row.season, id,
        seasonRow(row.season, 'player_id', id, ['pass_war', 'war']));
    for (const other of [absent('nfl.player_war'), absent('cfb.player_war', 403), absent('cfb.player_war', 500),
        new SDVRequestError(404, 'cfb.player_war', '{"detail":"row missing"}')]) {
        await expect(read(other)).rejects.toBe(other);
    }
    await expect(read(error, '../')).rejects.toBe(error);
    expect(processor).not.toHaveBeenCalled();
    processor.mockResolvedValueOnce(JSON.stringify(envelope('cfb-war', [])));
    expect(await read()).toEqual([]);
    const body = envelope('cfb-war', [row]);
    processor.mockResolvedValueOnce(JSON.stringify(body));
    expect(await read()).toEqual([row]);
    for (const change of [{ next: 'page' }, { panel: 'nfl-phases' }, { count: 2 }, { data: [{ ...row, season: 2019 }] }]) {
        processor.mockResolvedValueOnce(JSON.stringify({ ...body, ...change }));
        await expect(read()).rejects.toBe(error);
    }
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
    processor.mockResolvedValueOnce(JSON.stringify(envelope(league + '-ledger', rows)));
    expect(await read()).toEqual(normal);
    processor.mockRejectedValueOnce(new ProcessorError(404, 'not published'));
    expect(await read()).toBe('pending');
    for (const status of [401, 503, 504]) {
        processor.mockRejectedValueOnce(new ProcessorError(status, 'processor failed'));
        await expect(read()).rejects.toMatchObject({ status });
    }
    for (const invalid of [rows.slice(1), [rows[1], ...rows.slice(1)], [{ ...rows[0], team_id: '1' }, ...rows.slice(1)]]) {
        expect((await check(invalid)).status).toBe('fail');
        api.mockResolvedValueOnce(invalid);
        expect(await read()).toBe('pending');
        processor.mockResolvedValueOnce(JSON.stringify(envelope(league + '-ledger', invalid)));
        expect(await read()).toBe('pending');
    }
});
