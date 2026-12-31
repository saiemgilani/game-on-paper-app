import { expect, test } from 'vitest';
import { impact } from '../src/admin/datasetImpact';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

const lookup = (q: string, kind = '', league = '') => impact(new URLSearchParams({ q, type: kind, league }));
test('a published release resolves to the corresponding API table and real consumers', () => {
    const row = lookup('ncaa_wbb_rapm', 'release').rows.find(r => r.id === 'wbb/ncaa_rapm');
    expect(row?.features.map(f => f.name)).toContain('bball-college-impact-scatter');
    expect(lookup('ncaa_wbb_rapm', 'release', 'mbb').total).toBe(0);
    expect(lookup('nfl-raw').rows.some(r => r.id === 'nfl/espn_pbp')).toBe(true);
});
test('release filters include both season reports and literal dotted source keys still match', () => {
    for (const tag of ['espn_cfb_qa', 'espn_nfl_qa']) {
        expect(lookup(tag, 'release').rows[0].features.map(f => f.name)).toContain('data-checks');
    }
    const key = 'cfb.game_story_summary.pbp_partial';
    expect(lookup(key, 'source').rows[0].features.map(f => f.name)).toContain('game-story-partial');
});
test('query aliases, reverse search, deduplication and page clamping', () => {
    const season = lookup('/v1/wbb/shot_quality_season');
    expect(season.rows).toEqual(lookup('WBB.shot_quality_season').rows);
    expect(season.rows[0].features.map(f => f.name)).toContain('bball-poe');
    expect(lookup('bball-poe', 'table', 'wbb').rows.map(r => r.id).sort())
        .toEqual(['wbb/shot_quality_game', 'wbb/shot_quality_season']);
    const last = impact(new URLSearchParams({ page: '1000000' }));
    expect(last.page).toBe(last.pages);
    expect(last.rows.length).toBeGreaterThan(0);
    const expected = new Set(Object.values(FLAG_EVIDENCE).flatMap(f => f.reads.map(s => s.split('?')[0])).filter(id => id !== 'unknown'));
    const tables = lookup('', 'table');
    expect(tables.total).toBe(expected.size);
    for (let page = 1; page <= tables.pages; page++) {
        for (const row of impact(new URLSearchParams({ type: 'table', page: String(page) })).rows) {
            expect(expected.delete(row.id)).toBe(true);
            expect(new Set(row.features.map(f => f.name)).size).toBe(row.features.length);
        }
    }
    expect(expected.size).toBe(0);
});
