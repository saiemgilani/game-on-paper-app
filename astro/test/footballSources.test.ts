import { expect, test } from 'vitest';
import { footballSources } from '../scripts/lib/football-sources.mjs';
import { sourceReview } from '../scripts/lib/preview-sources.mjs';
import captured from './fixtures/nfl-coordinators.json';

const rows = captured.rows.map(row => Object.fromEntries(captured.columns.map((name, i) => [name, row[i]])));
const page = (data: unknown[]) => ({ status: 200, body: { count: data.length, data, next: null } });
const stamp = '2026-12-27T15:18:36Z';
const catalog = (extra: object = {}) => ({ status: 200, body: { datasets: { 'nfl.usage_players': stamp, ...extra } } });
const listed = catalog({ 'nfl.coordinator_seasons': stamp });
const absent = { status: 404, body: { detail: 'unknown table nfl.coordinator_seasons' } };
const unsupported = { status: 400, body: { detail: "unknown select column(s) ['pbp_partial']" } };

// Producer controls in python/tools/cfb_coverage.py. A complete 2024 game
// went to overtime. The 2007 and 2010 feeds stopped in different periods.
const stories = [
    { game_id: 272580024, n_periods: 2, pbp_partial: true },
    { game_id: 302450005, n_periods: 3, pbp_partial: true },
    { game_id: 401628333, n_periods: 5, pbp_partial: false },
];
const fetchRows = (path: string) => stories.filter(s => path.includes('game_id=' + s.game_id + '&'));

test('the three NFL controls use the same projected feed as the page', async () => {
    const sources = await footballSources(async (path: string) => path === 'meta' ? listed : page(path.startsWith('nfl/') ? rows : fetchRows(path)), 2026);
    expect(sources.map(r => r.state)).toEqual(['present', 'present', 'present', 'present']);
    const [failed] = await footballSources(async () => page(rows.filter(row => row.season !== 2024)), 2026);
    expect(failed).toMatchObject({ state: 'missing', views: { current: true, defense: false, career: false } });
    expect(JSON.stringify(sources)).not.toContain('matt-nagy');
});

test('coordinator registration and route visibility have distinct owner checks', async () => {
    const review = async (meta: object, pageResponse: object) =>
        sourceReview((await footballSources(async (path: string) => path === 'meta' ? meta : pageResponse, 2026))[0]);
    expect(await review(catalog(), absent)).toMatchObject({ state: 'missing', nextCheck: 'confirm-registration' });
    expect(await review(listed, absent)).toMatchObject({ state: 'missing', nextCheck: 'route-visibility' });
    expect(await review(catalog(), page(rows))).toMatchObject({ state: 'unavailable', listing: 'unlisted' });
    expect(await review(listed, page(rows))).toMatchObject({ state: 'present', listing: 'listed' });
});

test('the deployed missing marker cannot hide missing rows or turn a fallback into success', async () => {
    const results = await footballSources(async (path: string) => {
        if (path.startsWith('nfl/')) return absent;
        if (path.includes('pbp_partial')) return unsupported;
        return page(fetchRows(path).filter(s => !s.pbp_partial).map(({ game_id, n_periods }) => ({ game_id, n_periods })));
    }, 2026);
    expect(results.map(r => sourceReview(r).nextCheck)).toEqual([
        'catalog-and-visibility', 'restore-story', 'restore-story', 'schema-projection',
    ]);
    expect(results.slice(1).every(r => r.state === 'missing')).toBe(true);
});

test('unknown errors, partial pages, wrong games and false markers do not pass', async () => {
    for (const response of [{ status: 404, body: {} }, { ...page(rows), body: { ...page(rows).body, next: 'more' } }]) {
        expect((await footballSources(async () => response, 2026)).every(r => r.state === 'unavailable')).toBe(true);
    }
    const mismatch = await footballSources(async (path: string) => page(fetchRows(path).map(r => ({ ...r, pbp_partial: !r.pbp_partial }))), 2026);
    expect(mismatch.slice(1).every(r => r.state === 'mismatch')).toBe(true);
    const blocked = await footballSources(async (path: string) => path.includes('pbp_partial') ? unsupported : { status: 403 }, 2026);
    expect(blocked.every(r => sourceReview(r).nextCheck === 'access-policy')).toBe(true);
    expect((await footballSources(async () => { throw new Error('redacted'); }, 2026)).every(r => r.state === 'unavailable')).toBe(true);
});
