import { luckBoard } from '../src/resources/sdv/footballChecks';
import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { retrieveTeamSummaries } from '../src/resources/sdv/seasonSummaries';

const seasons: Record<number, Record<string, unknown>[]> = JSON.parse(
    readFileSync(new URL('./fixtures/cfb-luck.json', import.meta.url), 'utf8')).data;
const calls: URLSearchParams[] = [];
let failure: number;
let envelope: Record<string, unknown>;
let rows: Record<string, unknown>[];
vi.mock('astro:env/server', () => ({ getSecret: (name: string) => name === 'SDV_AUTH_TOKEN' ? 'test' : undefined }));
vi.mock('cloudflare:workers', () => ({ env: {
    SDV_API_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} },
} }));
vi.mock('../src/utils/telemetry', async orig => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (url.endsWith('/meta')) return Response.json({ datasets: {} });
        const q = new URL(url).searchParams;
        calls.push(q);
        if (q.get('select') === 'team_id,season') {
            const data = seasons[Number(q.get('season'))].map(({ team_id, season }) => ({ team_id, season }));
            return Response.json({ data, count: data.length, next: null });
        }
        if (failure && q.has('select')) return Response.json({ detail: 'unknown select column(s) [luck_fumble_rec_pct_off]' }, { status: failure });
        return Response.json({ data: rows, count: rows.length, next: null, ...envelope });
    },
}));

beforeEach(() => {
    calls.length = 0;
    failure = 400;
    envelope = {};
    rows = seasons[2025];
});

test.each([2004, 2025])('the compatibility read reproduces every published team, rank and missing rate in %i', async season => {
    rows = seasons[season].map(r => ({ ...r, excluded: 'never return this' }));
    const received = await retrieveTeamSummaries({ season, category: 'luck' });
    expect(calls).toHaveLength(3);
    expect(calls[0].get('select')).toContain('luck_opp_fg_pct_def_rank');
    expect(calls[1].get('select')).toBe('team_id,season');
    expect(calls[2].toString()).toBe('season=' + season + '&limit=150');
    expect(received).toEqual(seasons[season]);
});

test('other errors, categories, leagues and the future projected response never broaden the read', async () => {
    const board = { season: 2025, category: 'luck' };
    await retrieveTeamSummaries({ ...board, league: 'nfl' });
    await retrieveTeamSummaries({ ...board, category: 'turnover-luck' });
    await expect(retrieveTeamSummaries({ ...board, strict: true })).rejects.toMatchObject({ status: 400 });
    failure = 503;
    await retrieveTeamSummaries(board);
    failure = 0;
    expect(await retrieveTeamSummaries(board)).toEqual(seasons[2025]);
    expect(calls).toHaveLength(5);
    expect(calls.every(q => q.has('select'))).toBe(true);
});

test('incomplete, wrong-season and invalid full rows cannot populate the board', async () => {
    const board = { season: 2025, category: 'luck' };
    const replace = (first: Record<string, unknown>) => [first, ...rows.slice(1)];
    for (const data of [seasons[2004], replace({ ...rows[0], luck_opp_fg_pct_def: 79 }), Array(150).fill(rows[0]),
        replace({ season: 2025 }), rows.slice(1), replace(rows[1]), replace({ ...rows[0], team_id: 'unlisted' })]) {
        rows = data;
        expect(await retrieveTeamSummaries(board)).toEqual([]);
    }
});

test('a next page or a mismatched count blocks even a valid set of teams', async () => {
    for (const meta of [{ next: 'more' }, { count: rows.length + 1 }]) {
        envelope = meta;
        expect(await retrieveTeamSummaries({ season: 2025, category: 'luck' })).toEqual([]);
    }
});

test.each([2025, 2004])('the projected %i response rejects broken boards before caching or widening the request', async season => {
    failure = 0;
    const valid = seasons[season];
    const board = { season, category: 'luck' };
    rows = valid;
    expect(await retrieveTeamSummaries(board)).toEqual(valid);
    for (const first of [valid[1], { ...valid[0], season: 1999 }, { ...valid[0], luck_opp_fg_pct_def: -1 },
        { ...valid[0], luck_fumble_rec_pct_off_rank: 0 }, { ...valid[0], luck_opp_fg_pct_def_rank: 'unknown' }]) {
        rows = [first, ...valid.slice(1)];
        expect(await retrieveTeamSummaries(board)).toEqual([]);
    }
    rows = valid;
    envelope = { next: 'more' };
    expect(await retrieveTeamSummaries(board)).toEqual([]);
    expect(calls.every(q => q.get('select')?.includes('luck_fumble_rec_pct_off'))).toBe(true);
});

test('an empty projected board never qualifies for caching', () => {
    expect(luckBoard(2025, ['team_id', 'season'], [])({ count: 0, next: null, data: [] })).toBe(false);
});
