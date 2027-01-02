import { describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ head: vi.fn(), put: vi.fn(), fetch: vi.fn() }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    return { ...real, env: { ...real.env, PRO_BUCKET: { head: mocks.head, put: mocks.put } } };
});
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: mocks.fetch,
}));

import { buildSettledPack } from '../src/resources/python';

const id = '800000001';
function response(source: 'nfl' | 'waiting', completed = true) {
    const teamInfo = { home: { id: '1' }, away: { id: '2' } };
    return new Response(JSON.stringify({
        gameId: id, airYardsSource: source, teamInfo,
        header: { competitions: [{
            date: '2006-09-01T12:00:00Z', status: { type: { completed } },
            competitors: Object.values(teamInfo).map(team => ({ team })),
        }] },
        plays: [{ id: 1, pos_team: 1, homeScore: 7, awayScore: 0, air_yards: 0,
            winProbability: { before: 0.5, after: 1, added: 0.5 } }],
        advBoxScore: {},
    }), { status: source === 'waiting' ? 203 : 200 });
}

describe('refresh an invented archived final', () => {
    test('inspect without processing, preserve incomplete copies, then replace once', async () => {
        mocks.head.mockResolvedValueOnce(null);
        expect((await buildSettledPack('nfl', id, false, true)).state).toBe('missing');
        mocks.head.mockResolvedValue({ customMetadata: { processor: 'obsolete' } });
        expect((await buildSettledPack('nfl', id, false, true)).state).toBe('stale');
        expect(mocks.fetch).not.toHaveBeenCalled();
        mocks.fetch.mockResolvedValueOnce(response('waiting'));
        expect(await buildSettledPack('nfl', id)).toMatchObject({ state: 'failed', error: expect.stringContaining('air yards') });
        mocks.fetch.mockResolvedValueOnce(response('nfl', false));
        expect(await buildSettledPack('nfl', id)).toMatchObject({ state: 'failed', error: expect.stringContaining('settled final') });
        expect(mocks.put).not.toHaveBeenCalled();

        mocks.fetch.mockResolvedValueOnce(response('nfl'));
        mocks.put.mockRejectedValueOnce(new Error('synthetic write failure'));
        expect(await buildSettledPack('nfl', id)).toMatchObject({ state: 'failed', error: 'r2 write failed' });
        mocks.fetch.mockResolvedValueOnce(response('nfl'));
        const result = await buildSettledPack('nfl', id);
        expect(result.state).toBe('built');
        const [key, body, options] = mocks.put.mock.calls[1];
        expect(key).toContain('/nfl/' + id + '.json.gz');
        expect(key).toBe(mocks.head.mock.calls[0][0]);
        const saved = await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
        expect(saved).toMatchObject({ gameId: id, airYardsSource: 'nfl', plays: [{ air_yards: 0 }] });
        expect(options.customMetadata.processor).toBeTruthy();
        mocks.head.mockResolvedValue(options);
        expect((await buildSettledPack('nfl', id)).state).toBe('fresh');
        expect(mocks.fetch).toHaveBeenCalledTimes(4);
        expect(mocks.put).toHaveBeenCalledTimes(2);
    });
});
