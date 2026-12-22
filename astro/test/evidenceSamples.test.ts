import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { breakdownColumns } from '../src/utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../src/utils/specialTeamsPhase';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { checkSample } from '../scripts/lib/evidence-samples.mjs';

const api = 'https://data.sportsdataverse.org/v1/';
const samples = Object.values(FLAG_EVIDENCE).flatMap(e => (e.samples ?? []).map(sample => ({ e, sample })));

test('route samples only augment declared table reads and always bound the query', async () => {
    expect(samples.length).toBeGreaterThan(0);
    for (const { e, sample } of samples) {
        expect(e.reads).toContain(sample.read);
        expect(sample.metrics.length).toBeGreaterThan(0);
        if (sample.read === 'nfl/adjusted_breakdowns') expect(breakdownColumns('nfl')).toEqual(expect.arrayContaining(sample.metrics));
        if (sample.read === 'nfl/special_teams_phase') expect(SPECIAL_TEAMS_COLUMNS).toEqual(expect.arrayContaining(sample.metrics));
        const result = await checkSample(api, sample, async (url: string) => {
            const query = new URL(url).searchParams;
            expect(query.get('limit')).toBe(sample.read === 'nfl/player_props' ? '300' : '1');
            for (const [key, value] of Object.entries(sample.filter)) expect(query.get(key)).toBe(String(value));
            expect(query.get('season')).toBe(String(sample.season));
            expect(query.get('select')?.split(',')).toEqual(sample.columns ?? ['season', ...Object.keys(sample.filter), ...sample.metrics]);
            return { status: 404 };
        });
        expect(result.status).toBe('fail');
    }
});

test('wrong rows and bad metrics cannot certify a sample, and values stay private', async () => {
    const sample = FLAG_EVIDENCE['cfb-luck'].samples![0];
    const season: Record<string, unknown>[] = JSON.parse(readFileSync(new URL('./fixtures/cfb-luck.json', import.meta.url), 'utf8')).data[2025];
    const row = season.find(r => r.team_id === 333)!;
    expect(sample.columns).toEqual(expect.arrayContaining(['luck_fumble_rec_pct_off_rank', 'luck_opp_fg_pct_def_rank']));
    const check = (data: unknown[]) => checkSample(api, sample, async () => ({ status: 200, body: { data } }));
    const rejected = await checkSample(api, sample, async () => ({
        status: 400, body: { detail: "unknown select column(s) ['luck_fumble_rec_pct_off', 'luck_fumble_rec_pct_def', 'luck_opp_fg_pct_def']" },
    }));
    expect(rejected.status).toBe('fail');
    expect(rejected.reason).toContain('not selectable');
    expect((await check([{ ...row, luck_opp_fg_pct_def: 0 }])).status).toBe('pass');
    const good = await check([row]);
    expect(good.status).toBe('pass');
    expect(JSON.stringify(good)).not.toContain('0.384615');
    for (const data of [[], [{ ...row, season: 2024 }], [{ ...row, team_id: 1 }],
        [{ ...row, luck_opp_fg_pct_def: 79 }], [{ ...row, luck_opp_fg_pct_def: null }], [{ ...row, luck_fumble_rec_pct_off: 'NaN' }]]) {
        expect((await check(data)).status).toBe('fail');
    }
});

test('props can have unmapped players and missing lines before a usable row', async () => {
    const sample = FLAG_EVIDENCE['nfl-props'].samples![0];
    const row = { season: sample.season, ...sample.filter, athlete_id: 1, line: 0 };
    const check = (data: unknown[]) => checkSample(api, sample, async () => ({ status: 200, body: { data } }));
    expect((await check([{ ...row, line: null }, row])).status).toBe('pass');
    expect((await check([{ ...row, line: null }, { ...row, athlete_id: null }])).status).toBe('fail');
    expect((await check(Array(300).fill(row))).status).toBe('fail');
});

test('the complete NFL projections are required, including nullable columns', async () => {
    for (const [key, columns] of [['nfl-team-breakdowns', breakdownColumns('nfl')], ['nfl-special-teams-phase', SPECIAL_TEAMS_COLUMNS]] as const) {
        const sample = FLAG_EVIDENCE[key].samples![0];
        expect(sample.columns).toEqual(columns);
        const row = { ...Object.fromEntries(columns.map(k => [k, null])), season: sample.season, ...sample.filter,
            epa_all_off_shrunk: 0, epa_all_def_shrunk: 0, st_epa_per_game: 0 };
        const check = () => checkSample(api, sample, async () => ({ status: 200, body: { data: [row] } }));
        expect((await check()).status).toBe('pass');
        Reflect.deleteProperty(row, columns.at(-1)!);
        expect((await check()).status).toBe('fail');
    }
});
