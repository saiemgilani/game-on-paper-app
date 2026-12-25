import { expect, test } from 'vitest';
import { previewSources } from '../scripts/lib/preview-sources.mjs';

// SDV NBA 2025 postseason on Dec 25 2026. One earlier game plus all five 30+ point Finals lines.
const playoffs = [
    [401769740, 3908809, 48], [401766126, 4593803, 40], [401766122, 4278073, 38],
    [401766125, 4278073, 35], [401766123, 4278073, 34], [401766126, 4278073, 31],
].map(([game_id, athlete_id, pts]) => ({ game_id, athlete_id, pts, season_type: 3, season: 2025 }));
const page = (data: unknown[]) => ({ status: 200, body: { data, count: data.length } });
// First row of the 2025 travel control.
const location = { season: 2025, game_id: 401756849, team_id: 12, opponent_id: 62, is_home: true, dist_from_home_km: 0, tz_shift_from_home: 0, rest_days: null };
const probe = (rounded: unknown, travel: unknown, control: unknown = page(playoffs)) => previewSources(async (path: string) => {
    if (path.startsWith('cfb/game_locations?')) return travel;
    return path.endsWith('&round=finals') ? rounded : control;
});

test('requires the captured Finals lines and an independently working broader query', async () => {
    const finals = playoffs.slice(1);
    const rows = await probe(page(finals), page([location]));
    expect(rows.map(r => r.state)).toEqual(['present', 'present', 'mismatch']);
    expect((await probe(page(playoffs), page([])))[0].state).toBe('mismatch');
    expect((await probe(page(finals), page([]), page(finals)))[0].state).toBe('unavailable');
    expect((await probe(page([...finals, finals[0]]), page([])))[0].state).toBe('unavailable');
});

test('checks both travel filters and requires season evidence from the response', async () => {
    const requested: string[] = [];
    const limits: (string | null)[] = [];
    const rows = await previewSources(async (path: string) => {
        const params = new URLSearchParams(path.split('?')[1]);
        if (path.startsWith('nba/game_finder?')) {
            limits.push(params.get('limit'));
            return page(playoffs);
        }
        const season = params.get('season') ?? '';
        requested.push(season);
        if (!params.get('select')?.split(',').includes('season')) return page([]);
        return season === '2025' ? page([location]) : page([]);
    });
    expect(limits).toEqual(['100', '100']);
    expect(requested.sort()).toEqual(['2025', '2026']);
    expect(rows.slice(1).map(r => [r.season, r.state])).toEqual([[2025, 'present'], [2026, 'missing']]);
    expect((await probe(page(playoffs), page([{ ...location, season: null }])))[1].state).toBe('unavailable');
});

test('separates explicit missing capabilities from network or authentication failures', async () => {
    const rows = await probe({ status: 400, body: { detail: "unknown parameter 'round'" } },
        { status: 404, body: { detail: 'unknown table cfb.game_locations' } });
    expect(rows.map(r => r.state)).toEqual(['missing', 'missing', 'missing']);
    const denied = await probe({ status: 400 }, { status: 403 });
    expect(denied.every(r => r.state === 'unavailable')).toBe(true);
    expect((await probe(page(playoffs), page([{}])))[1].state).toBe('unavailable');
    const failed = await previewSources(async () => { throw new Error('private'); });
    expect(failed.every(r => r.state === 'unavailable')).toBe(true);
    expect(JSON.stringify(failed)).not.toContain('private');
});
