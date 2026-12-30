import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, vi } from 'vitest';
import { ngsBoardCheck } from '../src/resources/ngs';
import { ngsBoard, ngsRows } from '../src/utils/ngs';
import { coachBoardCheck } from '../src/resources/sdv/coachChecks';
import { bballCoachSelect } from '../src/utils/bballCoaches';
import { BASKETBALL_LEAGUES } from '../src/utils/league';
import { retrieveAllTimePlayerSeasons, SummaryType } from '../src/resources/sdv';

const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const ngs = JSON.parse(fixture('nfl-ngs-2025.json').toString());
const table = <T>(data: T[]) => ({ count: data.length, next: null, data });

test('expected completion plus CPOE stays on the completion percentage scale', () => {
    const check = ngsBoardCheck(ngsBoard('passing')!, 2025, null);
    for (const row of ngs.passing) {
        const sample = { season: 2025, week: 0, ...row };
        const passes = (over: number | null) => check(table([{ ...sample, completion_percentage_above_expectation: over }]));
        const base = row.expected_completion_percentage;
        expect(passes(row.completion_percentage_above_expectation)).toBe(true);
        for (const over of [null, -base, 100 - base]) expect(passes(over)).toBe(true);
        for (const over of [-base - 1, 101 - base]) expect(passes(over)).toBe(false);
    }
});

test('tracking rows use a textual position and can fall back to the alternate label', () => {
    const board = ngsBoard('receiving')!;
    const [first] = ngs.receiving;
    const show = (primary: unknown, fallback?: string) =>
        ngsRows([{ ...first, player_position: primary, position: fallback }], new Map(), board, board.sort)[0].position;
    expect(show(first.player_position)).toBe(first.player_position);
    expect(show('TE/WR')).toBe('TE/WR');
    expect(show(' ', first.player_position)).toBe(first.player_position);
    expect(show({})).toBe('');
});

let payload: unknown[] = [];
vi.mock('../src/utils/telemetry', async orig => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => Response.json(String(url).endsWith('/v1/meta') ? {} : table(payload)),
}));
const read = (data: unknown[], league: 'cfb' | 'nfl', category = SummaryType.PASSING) => {
    payload = data;
    return retrieveAllTimePlayerSeasons({ category, league, metric: 'TEPA' });
};

test('one player can qualify for two clubs but not twice for the same team in different ID formats', async () => {
    const { nfl_receiving_2024: rows } = JSON.parse(fixture('neighbors-ranked-rows.json').toString());
    const traded = rows.filter((r: { player_id: string }) => r.player_id === '00-0031544')
        .sort((a: { TEPA: number }, b: { TEPA: number }) => b.TEPA - a.TEPA);
    expect(traded).toHaveLength(2);
    expect(await read(traded, 'nfl', SummaryType.RECEIVING)).toEqual(traded);
    const [one] = traded;
    for (const team_id of ['0' + one.team_id, null, 0, false, '1e1']) {
        expect(await read([one, { ...one, team_id }], 'nfl', SummaryType.RECEIVING)).toBeNull();
    }
});

test('the NFL and college season boards cannot swap player namespaces', async () => {
    const { nfl_passing: nfl, cfb_passing: college } = JSON.parse(fixture('all-time-passing.json').toString());
    for (const [league, rows, foreign] of [['nfl', nfl, college], ['cfb', college, nfl]] as const) {
        expect(await read(rows, league)).toEqual(rows);
        for (const id of [foreign[0].player_id, 'player/123']) {
            expect(await read([{ ...rows[0], player_id: id }], league)).toBeNull();
        }
    }
});

test('sort coaches by the win percentage of the displayed record, including partial careers', () => {
    const load = (name: string) => JSON.parse(gunzipSync(fixture(name + '.json.gz')).toString());
    const boards = { ...load('bball-coaches-2025'), ...load('bball-college-coaches-2025') };
    for (const league of BASKETBALL_LEAGUES) {
        const board = boards[league];
        for (const season of [null, board.season]) {
            const data = season === null ? board.careers : board.seasons;
            const check = coachBoardCheck(season, 500, bballCoachSelect(season === null));
            expect(check({ count: data.length, next: null, data })).toBe(true);
            const [row] = data;
            const win_pct = (row.wins + (row.losses ? 1 : -1)) / row.games;
            expect(check({ count: 1, next: null, data: [{ ...row, win_pct }] })).toBe(false);
        }
    }
});
