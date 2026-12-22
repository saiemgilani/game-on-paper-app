import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { retrieveTeamSummaries } from '../src/resources/sdv/seasonSummaries';

const seasons: Record<number, Record<string, unknown>[]> = JSON.parse(
    readFileSync(new URL('./fixtures/cfb-luck.json', import.meta.url), 'utf8')).data;
const calls: URLSearchParams[] = [];
let failure: number;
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
        if (failure && q.has('select')) return Response.json({ detail: 'unknown select column(s) [luck_fumble_rec_pct_off]' }, { status: failure });
        return Response.json({ data: rows });
    },
}));

beforeEach(() => {
    calls.length = 0;
    failure = 400;
    rows = seasons[2025];
});

test.each([2004, 2025])('the compatibility read reproduces every published team, rank and missing rate in %i', async season => {
    rows = seasons[season].map(r => ({ ...r, excluded: 'never return this' }));
    const received = await retrieveTeamSummaries({ season, category: 'luck' });
    expect(calls).toHaveLength(2);
    expect(calls[0].get('select')).toContain('luck_opp_fg_pct_def_rank');
    expect(calls[1].toString()).toBe('season=' + season + '&limit=150');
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
    for (const data of [seasons[2004], [{ ...rows[0], luck_opp_fg_pct_def: 79 }], Array(150).fill(rows[0]), [{ season: 2025 }]]) {
        rows = data;
        expect(await retrieveTeamSummaries(board)).toEqual([]);
    }
});
