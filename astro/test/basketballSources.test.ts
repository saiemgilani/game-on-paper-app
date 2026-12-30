import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { basketballSources } from '../scripts/lib/basketball-sources.mjs';

// The captures omit the query keys where the season, game or qualified cohort
// was fixed by construction. See the corresponding entries in fixtures/README.
const fixture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const games = fixture('ncaa-tournament-games');
const outlook = fixture('preseason-mbb-2026');
const ranks = fixture('player-ranks');
const splits = fixture('box-splits');
type Row = Record<string, unknown>;
const captures: Record<string, Row[]> = {
    'mbb/ncaa_tournament_games': games.mbb,
    'wbb/ncaa_tournament_games': games.wbb,
    'mbb/preseason_outlook': outlook.map((r: Row) => ({ ...r, season: 2026 })),
};
for (const league of ['nba', 'mbb']) {
    const { season, rows, columns } = ranks[league];
    captures[league + '/player_season_ranks'] = rows.map((values: number[]) => ({
        season, qualified: true, ...Object.fromEntries(columns.map((key: string, i: number) => [key, values[i]])),
    }));
    const game = splits[league];
    const game_id = league === 'nba' ? game.crosswalk[0].nba_game_id : game.box[0].contest_id;
    captures[(league === 'nba' ? 'nba_stats' : league) + '/game_player_box_splits'] =
        game.splits.map((r: Row) => ({ ...r, game_id, season: game.season }));
}

const page = (data: Row[]) => ({ status: 200, body: { data, count: data.length, next: null } });

test('checks every league in the preview manifests and reproduces seven producer controls', async () => {
    const calls: string[] = [];
    const limits: number[] = [];
    const results = await basketballSources(async (path: string) => {
        const [table, query] = path.split('?');
        calls.push(table);
        const params = new URLSearchParams(query);
        limits.push(Number(params.get('limit')));
        if (!captures[table]) return { status: 404, body: { detail: 'unknown table ' + table.replace('/', '.') } };
        const selected = params.get('select')!.split(',');
        const filters = [...params].filter(([key]) => key !== 'select' && key !== 'limit');
        const rows = captures[table].filter(r => filters.every(([key, value]) => String(r[key]) === value));
        return page(rows.map(row => Object.fromEntries(selected.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))));
    });
    const boards = ['bball-ncaa-history', 'bball-preseason', 'bball-player-rank-table', 'bball-box-splits'] as const;
    const tables = boards.flatMap(name => FLAG_EVIDENCE[name].reads)
        .filter(read => /\/(ncaa_tournament_games|preseason_outlook|player_season_ranks|game_player_box_splits)$/.test(read));
    expect([...calls].sort()).toEqual([...tables].sort());
    expect(calls).toHaveLength(12);
    expect(limits).toEqual(calls.map(table => captures[table] ? 2 : 1));
    // The report is public. No extra fields, query text or provider rows.
    expect(results).toStrictEqual(calls.map(source => ({
        source, season: source === 'nba_stats/game_player_box_splits' ? 2025 : 2026,
        ...(captures[source] ? { control: 'capture', state: 'present', http: 200 }
            : { control: 'sample', state: 'missing', http: 404 }),
    })));
});

test('the five shape-only probes require season, filters, selected columns and usable metrics', async () => {
    // Exercise the common schemas with real 2026 men's rows. These are parser
    // controls only. There is no matching women's capture for a parity claim.
    const rank = captures['mbb/player_season_ranks'][0];
    const split = captures['mbb/game_player_box_splits'].find(r => r.period === 1)!;
    const samples: Record<string, Row> = {
        'wbb/preseason_outlook': captures['mbb/preseason_outlook'][0],
        'wbb/player_season_ranks': rank, 'wnba/player_season_ranks': rank,
        'wbb/game_player_box_splits': split, 'wnba_stats/game_player_box_splits': split,
    };
    const requests = new Map<string, URLSearchParams>();
    const states = async (patch: Row) => (await basketballSources(async (path: string) => {
        const [table, query] = path.split('?');
        if (!samples[table]) return page([]);
        const params = new URLSearchParams(query);
        requests.set(table, params);
        const row = { ...samples[table], ...patch };
        const fields = params.get('select')!.split(',');
        return page([Object.fromEntries(fields.map(key => [key, row[key]]))]);
    })).filter(r => r.control === 'sample').map(r => r.state);
    // The captured MBB row is a real tie for positions 2553 and 2554.
    expect(rank.pts_pg_rank).toBe(2553.5);
    expect(await states({})).toEqual(Array(5).fill('present'));
    for (const [table, row] of Object.entries(samples)) {
        const params = requests.get(table)!;
        const filter = table.endsWith('/player_season_ranks') ? { qualified: 'true' }
            : table.endsWith('/game_player_box_splits') ? { family: 'period', period: '1' } : {};
        expect([...params].filter(([key]) => key !== 'select').sort())
            .toEqual(Object.entries({ season: '2026', ...filter, limit: '1' }).sort());
        expect(params.getAll('select')).toHaveLength(1);
        expect(params.get('select')!.split(',').sort()).toEqual(Object.keys(row).sort());
    }
    for (const invalid of [0.5, 2.25, Number.MAX_SAFE_INTEGER, '2']) {
        const invalidRanks = await states({ rating_rank: invalid, pts_pg_rank: invalid });
        expect(invalidRanks.filter(state => state === 'unavailable')).toHaveLength(3);
    }
    expect(await states({ season: 2025 })).toEqual(Array(5).fill('mismatch'));
    expect(await states({ rating: null, pts_pg_rank: 0, seconds: -1 })).toEqual(Array(5).fill('unavailable'));
    const wrong = await states({ qualified: false, period: 2 });
    expect(wrong.filter(state => state === 'mismatch')).toHaveLength(4);
    const missing = await basketballSources(async (path: string) => {
        const sample = { ...samples[path.split('?')[0]] };
        delete sample.team_id;
        return page([sample]);
    });
    expect(missing.filter(r => r.control === 'sample').every(r => r.state === 'unavailable')).toBe(true);
});

test('rejects ignored filters, wrong results and truncated or malformed responses', async () => {
    const final = games.mbb.find((r: Row) => r.season === 2026 && r.teams_left === 2);
    const probe = async (result: unknown) => (await basketballSources(async () => result))[0].state;
    expect(await probe(page([]))).toBe('missing');
    expect(await probe(page([games.wbb.find((r: Row) => r.season === 2026 && r.teams_left === 2)]))).toBe('mismatch');
    expect(await probe(page([{ ...final, season: 2025 }]))).toBe('mismatch');
    expect(await probe(page([final, final]))).toBe('mismatch');
    const partial = { ...final };
    delete partial.winner_score;
    expect(await probe(page([partial]))).toBe('unavailable');
    expect(await probe({ status: 200, body: { data: [final], count: 1 } })).toBe('unavailable');
    expect(await probe({ status: 200, body: { data: [final], count: 2, next: null } })).toBe('unavailable');
    expect(await probe({ status: 200, body: { data: [final], count: 1, next: 'more' } })).toBe('unavailable');
});

test('all selected first-period counts must be nonnegative safe integers', async () => {
    const rows = ['nba_stats', 'mbb'].flatMap(schema => captures[schema + '/game_player_box_splits']
        .filter(r => r.family === 'period' && r.period === 1));
    expect(rows).toHaveLength(36);
    const counts = Object.keys(rows[0]).filter(key =>
        !['season', 'game_id', 'team_id', 'player_id', 'family', 'split', 'period', 'seconds'].includes(key));
    expect(counts).toHaveLength(13);
    for (const row of rows) {
        for (const key of counts) {
            expect(Number.isSafeInteger(row[key])).toBe(true);
            expect(row[key]).toBeGreaterThanOrEqual(0);
        }
    }
    const sample = rows.find(r => r.season === 2026)!;
    for (const [i, key] of counts.entries()) {
        const bad = [null, -1, 0.5, 2 ** 53][i % 4];
        const result = await basketballSources(async () => page([{ ...sample, [key]: bad }]));
        expect(result.find(r => r.source === 'wbb/game_player_box_splits')?.state).toBe('unavailable');
    }
});

test('pins the side of the player split and preserves the NBA game ID prefix', async () => {
    const row = captures['nba_stats/game_player_box_splits'].find(r => r.player_id === 1627747 && r.period === 1)!;
    const state = async (patch: Row) => (await basketballSources(async () => page([{ ...row, ...patch }])))
        .find(r => r.source === 'nba_stats/game_player_box_splits')?.state;
    expect(await state({ team_id: splits.nba.crosswalk[0].nba_home_team_id })).toBe('mismatch');
    expect(await state({ game_id: Number(row.game_id) })).toBe('mismatch');
});

test('an empty NBA split distinguishes a missing player, period, game or season without passing', async () => {
    const table = 'nba_stats/game_player_box_splits';
    const row = captures[table].find(r => r.player_id === 1627747 && r.period === 1)!;
    const check = async (replies: object[]) => {
        const results = await basketballSources(async (path: string) => path.startsWith(table + '?')
            ? replies.shift() : { status: 403 });
        return results.find(r => r.source === table);
    };
    for (const [i, coverage] of ['player-coverage', 'period-coverage', 'game-coverage', 'season-coverage'].entries()) {
        const replies = [...Array(i + 1).fill(page([])), page([row])];
        expect(await check(replies)).toMatchObject({ state: 'missing', coverage });
    }
    expect(await check([page([]), page([]), page([]), page([]), page([{ season: 2027 }])]))
        .toMatchObject({ state: 'missing', coverage: 'season-coverage', newerSeason: 2027 });
    for (const bad of [{ status: 403 }, page([{ ...row, season: 2024 }]), { status: 200, body: { count: 1, data: [null], next: null } }]) {
        expect(await check([page([]), bad])).toMatchObject({ state: 'missing', coverage: 'verify-response' });
    }
});

test('unknown-table responses are scoped and outages neither disclose errors nor stop other checks', async () => {
    const statuses = await basketballSources(async (path: string) => {
        if (path.startsWith('mbb/')) throw new Error('private');
        return { status: 404, body: { detail: 'unknown table wbb.preseason_outlook' } };
    });
    expect(statuses.filter(r => r.state === 'missing').map(r => r.source)).toEqual(['wbb/preseason_outlook']);
    expect(statuses.filter(r => r.state === 'unavailable')).toHaveLength(11);
    expect(JSON.stringify(statuses)).not.toContain('private');
});
