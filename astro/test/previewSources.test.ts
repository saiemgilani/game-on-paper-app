import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { nflPropsSource, reviewNflProps, previewSources, projectionSources, sourceReview } from '../scripts/lib/preview-sources.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

// SDV NBA 2025 postseason on Dec 25 2026. One earlier game plus all five 30+ point Finals lines.
const playoffs = [
    [401769740, 3908809, 48], [401766126, 4593803, 40], [401766122, 4278073, 38],
    [401766125, 4278073, 35], [401766123, 4278073, 34], [401766126, 4278073, 31],
].map(([game_id, athlete_id, pts]) => ({ game_id, athlete_id, pts, season_type: 3, season: 2025 }));
const page = (data: unknown[]) => ({ status: 200, body: { data, count: data.length, next: null } });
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

test('operator hints distinguish unsupported round, missing table, empty season and generic 404', async () => {
    const unsupported = { status: 400, body: { detail: "unknown parameter 'round'" } };
    const absent = { status: 404, body: { detail: 'unknown table cfb.game_locations' } };
    const rows = await probe(unsupported, absent);
    expect(rows.map(row => sourceReview(row).nextCheck))
        .toEqual(['round-parameter', 'release-and-ingest', 'release-and-ingest']);
    expect(sourceReview({ source: 'nba/game_finder', state: 'unavailable', http: 400, controlHttp: 403 }))
        .toMatchObject({ nextCheck: 'access-policy' });
    for (const [response, check] of [
        [page([]), 'season-coverage'], [{ status: 403 }, 'access-policy'], [{ status: 404 }, 'verify-response'],
    ] as const) {
        expect(sourceReview((await probe(unsupported, response))[1]).nextCheck).toBe(check);
    }
    expect(sourceReview({ ...rows[1], source: 'mbb/player_season_ranks' }).nextCheck).toBe('derived-table-build');
});

test('incomplete playoff pages and malformed travel values cannot qualify a recovered source', async () => {
    const finals = page(playoffs.slice(1));
    const partial = { ...finals, body: { ...finals.body, next: 'pending' } };
    for (const invalid of [{ dist_from_home_km: -1 }, { tz_shift_from_home: 25 }, { rest_days: '' }, { team_id: [12] }]) {
        const rows = await probe(partial, page([{ ...location, ...invalid }]));
        expect(rows.slice(0, 2).map(r => r.state)).toEqual(['unavailable', 'unavailable']);
    }
});

test('props diagnostics separate a missing publisher check from an unserved listed route', async () => {
    const stamp = '2026-12-27T15:18:36Z';
    const meta = { 'nfl.usage_players': stamp };
    const listed = { ...meta, 'nfl.player_props': stamp };
    const review = async (before: object, after = before) => {
        const catalogs = [before, after];
        return sourceReview(await reviewNflProps(async (path: string) => path === 'meta'
            ? { status: 200, body: { datasets: catalogs.shift() } }
            : { status: 404, body: { detail: 'unknown table nfl.player_props' } }));
    };
    expect(await review(meta)).toMatchObject({ listing: 'unlisted', nextCheck: 'confirm-publisher', publisher: 'unverified' });
    expect(await review(listed)).toMatchObject({ listing: 'listed', nextCheck: 'route-visibility' });
    expect(await review(meta, { 'nfl.usage_players': '2026-12-28T00:01:00Z' }))
        .toMatchObject({ listing: 'changed', state: 'unavailable' });
    expect(await review(meta, listed)).toMatchObject({ listing: 'changed', state: 'unavailable' });
    for (const data of [{}, { ...meta, 'nfl.player_props': 'bad' }, { 'nfl.usage_players': '0' }]) {
        expect(await review(data)).toMatchObject({ listing: 'unknown', nextCheck: 'catalog-and-visibility' });
    }
});

test('the NFL panel control distinguishes an unserved table from denied access and incomplete results', async () => {
    const sample = FLAG_EVIDENCE['nfl-props'].samples![0];
    if (!('game_id' in sample.filter)) throw new Error('expected an NFL game control');
    const paths: string[] = [];
    const missing = await nflPropsSource(async (path: string) => {
        paths.push(path);
        return { status: 404, body: { detail: 'unknown table nfl.player_props' } };
    });
    expect(missing).toEqual({ source: sample.read, season: sample.season, state: 'missing', http: 404 });
    const [table, query] = paths[0].split('?');
    expect(table).toBe(sample.read);
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ season: String(sample.season),
        game_id: String(sample.filter.game_id), select: sample.columns!.join(','), limit: '300' });
    for (const status of [403, 404, 503]) {
        const result = await nflPropsSource(async () => ({ status, body: { detail: 'private' } }));
        expect(result.state).toBe('unavailable');
        expect(JSON.stringify(result)).not.toContain('private');
    }
    expect((await nflPropsSource(async () => page([]))).state).toBe('mismatch');
    for (const body of [{ ...page([]).body, next: 'cursor' }, { ...page([]).body, count: 1 },
        { data: [] }, page(Array(300).fill(null)).body]) {
        expect((await nflPropsSource(async () => ({ status: 200, body }))).state).toBe('unavailable');
    }
    expect((await nflPropsSource(async () => { throw new Error('private'); })).state).toBe('unavailable');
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

test('the two projected box reads qualify independently with the captured player and points cohorts', async () => {
    const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/projected-box.json.gz', import.meta.url))).toString());
    const player = { season: 2027, ...fixture.box.find((r: { game_id: string, player_id: number }) => r.game_id === '0022600010' && r.player_id === 203083) };
    const grade = { season: 2027, ...fixture.grades.find((r: { game_date: string, stat: string }) => r.game_date === '2026-12-23' && r.stat === 'pts') };
    const states = async (players: unknown, grades: unknown) => (await projectionSources(async (path: string) => {
        const [table, params] = path.split('?');
        const query = new URLSearchParams(params);
        expect(query.get('season')).toBe('2027');
        expect(query.get('limit')).toBe('3');
        if (table === 'nba_stats/projected_box') {
            expect(query.get('game_id')).toBe(player.game_id);
            expect(query.get('player_id')).toBe(String(player.player_id));
            return players;
        }
        expect(table).toBe('nba_stats/projected_box_grades');
        expect(query.get('game_date')).toBe(grade.game_date);
        return grades;
    })).map(r => r.state);
    expect(await states(page([player]), page([grade]))).toEqual(['present', 'present']);
    const strings = { ...player, player_id: String(player.player_id), team_id: String(player.team_id) };
    expect(await states(page([strings]), page([grade]))).toEqual(['present', 'present']);
    expect(await states(page([{ ...strings, player_id: '0' + strings.player_id }]), page([{ ...grade, before_tip: true }])))
        .toEqual(['mismatch', 'mismatch']);
    expect(await states(page([{ ...strings, team_id: [strings.team_id] }]), page([{ ...grade, n: grade.n - 1 }])))
        .toEqual(['mismatch', 'mismatch']);
    const incomplete = { status: 200, body: { data: [player], count: 1 } };
    expect(await states(incomplete, { status: 200, body: { ...page([grade]).body, next: 'more' } }))
        .toEqual(['unavailable', 'unavailable']);
    expect(await states(page([player]), { status: 404, body: { detail: 'unknown table nba_stats.projected_box_grades' } }))
        .toEqual(['present', 'missing']);
    expect(await states(page([]), page([grade]))).toEqual(['missing', 'present']);
    expect(await states(page([player, player]), page([grade, grade]))).toEqual(['mismatch', 'mismatch']);
    expect(await states(page([{ ...player, game_id: '22600010' }]), page([{ ...grade, n: null }]))).toEqual(['mismatch', 'unavailable']);
    expect(await states({ status: 403 }, { status: 404 })).toEqual(['unavailable', 'unavailable']);
    const failed = await projectionSources(async () => { throw new Error('secret'); });
    expect(failed.every(r => r.state === 'unavailable')).toBe(true);
    expect(JSON.stringify(failed)).not.toContain('secret');
});
