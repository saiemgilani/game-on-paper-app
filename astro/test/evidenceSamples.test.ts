import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';
import { breakdownColumns } from '../src/utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../src/utils/specialTeamsPhase';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { LUCK_SAMPLES, checkSample, compareLuckBoards } from '../scripts/lib/evidence-samples.mjs';

const api = 'https://data.sportsdataverse.org/v1/';
const samples = Object.values(FLAG_EVIDENCE).flatMap(e => (e.samples ?? []).map(sample => ({ e, sample })));

// Real projected Data API responses captured on 2026-12-22. For the NFL,
// the page's numeric ESPN ID is deliberately different from its GSIS key.
const players = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/player-samples-2026-12-22.json', import.meta.url), 'utf8'));
test.each([
    ['nfl-player-war', 'nfl-2025-war', 'nfl-2024-war'],
    ['bball-war', 'nba-2027-war', 'nba-2026-war'],
    ['bball-impact', 'nba-2027-impact', 'nba-2026-impact'],
    ['wnba-play-styles', 'wnba-2025-style'],
].filter(([flag]) => FLAG_EVIDENCE[flag]))('%s validates the player attached to each sampled route', async (flag, ...fixtures) => {
    const { samples, routes } = FLAG_EVIDENCE[flag];
    expect(routes).toHaveLength(fixtures.length);
    expect(samples).toHaveLength(fixtures.length);
    for (const [index, key] of fixtures.entries()) {
        const sample = samples![index];
        const check = (body: unknown) => checkSample(api, sample, async () => ({ status: 200, body }));
        expect((await check(players[key])).status).toBe('pass');
        // Each control has the same season, schema and cardinality as the positive row.
        expect(await check(players['alt-' + key])).toMatchObject({ status: 'fail', reason: 'sample identity mismatch' });
    }
});

test.each(['cfb-player-war', 'nfl-player-war'])('%s requires a populated total, even when the other cells have dashes', flag => {
    // The Value component shares this row, captured from Mahomes' 2025 page.
    const row = '<tr id="player-value-war"><th scope="row" class="text-left fw-bold" colspan="1">Total</th><td class="text-center numeral fw-bold" colspan="1">2.66</td><td class="text-center numeral" colspan="1">—</td><td class="text-center numeral" colspan="1">—</td></tr>';
    const table = JSDOM.fragment(`<div data-flag="${flag}"><table>${row}</table></div>`);
    const selector = FLAG_EVIDENCE[flag].selector!;
    expect(table.querySelector(selector)?.textContent).toBe('2.66');
    table.querySelector('td')!.replaceChildren();
    expect(table.querySelector(selector)).toBeNull();
});

test('route samples only augment declared table reads and always bound the query', async () => {
    expect(samples.length).toBeGreaterThan(0);
    for (const { e, sample } of samples) {
        expect(e.reads).toContain(sample.read);
        expect(sample.metrics.length).toBeGreaterThan(0);
        if (sample.read === 'nfl/adjusted_breakdowns') expect(breakdownColumns('nfl')).toEqual(expect.arrayContaining(sample.metrics));
        if (sample.read === 'nfl/special_teams_phase') expect(SPECIAL_TEAMS_COLUMNS).toEqual(expect.arrayContaining(sample.metrics));
        const result = await checkSample(api, sample, async (url: string) => {
            const query = new URL(url).searchParams;
            expect(query.get('limit')).toBe(sample.read === 'nfl/player_props' ? '300' : sample.read.endsWith('/team_adjustment_ledger') ? '60' : '2');
            for (const [key, value] of Object.entries(sample.filter)) expect(query.get(key)).toBe(String(value));
            expect(query.get('season')).toBe(String(sample.season));
            expect(query.get('select')?.split(',')).toEqual(sample.columns ?? ['season', ...Object.keys(sample.filter), ...sample.metrics]);
            return { status: 404 };
        });
        expect(result.status).toBe('fail');
    }
});

test('wrong rows and bad metrics cannot certify a sample, and values stay private', async () => {
    const sample = LUCK_SAMPLES[0];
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
    for (const data of [[], [row, row], [{ ...row, team_id: [333] }], [{ ...row, luck_opp_fg_pct_def_rank: null }], [{ ...row, season: 2024 }], [{ ...row, team_id: 1 }],
        [{ ...row, luck_opp_fg_pct_def: 79 }], [{ ...row, luck_opp_fg_pct_def: null }], [{ ...row, luck_fumble_rec_pct_off: 'NaN' }]]) {
        expect((await check(data)).status).toBe('fail');
    }
});

test('props can have unmapped players and missing lines before a usable row', async () => {
    const sample = FLAG_EVIDENCE['nfl-props'].samples![0];
    const row = { ...Object.fromEntries(sample.columns!.map(k => [k, null])),
        season: sample.season, ...sample.filter, player_name: 'Player', athlete_id: 1, stat: 'pass_tds', line: 0 };
    const check = (data: unknown[]) => checkSample(api, sample, async () => ({ status: 200, body: { data } }));
    expect((await check([{ ...row, line: null }, row])).status).toBe('pass');
    expect((await check([{ ...row, line: null }, { ...row, athlete_id: null }])).status).toBe('fail');
    expect((await check([{ ...row, line: 'NaN' }, row])).status).toBe('fail');
    expect((await check([{ ...row, stat: 'unexpected' }])).status).toBe('fail');
    expect((await check([{ ...row, athlete_id: -1 }])).status).toBe('fail');
    for (const field of [{ player_name: null }, { over_prob: 1.1 }, { n_books: -1 }, { under_price: 'bad' }]) {
        expect((await check([{ ...row, ...field }, row])).status).toBe('fail');
    }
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
        const metric = columns.find(k => !['season', 'team_id', ...sample.metrics].includes(k))!;
        Reflect.set(row, metric, 'invalid');
        expect((await check()).status).toBe('fail');
        Reflect.set(row, metric, null);
        Reflect.deleteProperty(row, columns.at(-1)!);
        expect((await check()).status).toBe('fail');
    }
});

test('a truncated response cannot certify a single player release', async () => {
    const sample = FLAG_EVIDENCE['cfb-player-war'].samples![0];
    const data = JSON.parse(readFileSync(new URL('./fixtures/cfb-player-war.json', import.meta.url), 'utf8')).data
        .filter((row: { player_id: number }) => row.player_id === 5164313);
    const check = (meta: object) => checkSample(api, sample, async () => ({ status: 200, body: { data, ...meta } }));
    expect((await check({ count: 1, next: null })).status).toBe('pass');
    expect((await check({ count: 1, next: 'more' })).status).toBe('fail');
    expect((await check({ count: 2, next: null })).status).toBe('fail');
});

test('the Luck preflight compares all fifteen new columns and the independent release rates and ranks', async () => {
    const captured = JSON.parse(readFileSync(new URL('./fixtures/cfb-luck-contract.json', import.meta.url), 'utf8'));
    const oracle = JSON.parse(readFileSync(new URL('./fixtures/cfb-luck.json', import.meta.url), 'utf8')).data;
    for (const sample of LUCK_SAMPLES) {
        const full = captured.find((r: { season: number }) => r.season === sample.season);
        const fixture = oracle[sample.season].filter((r: { team_id: number }) => r.team_id === full.team_id);
        const check = (projection: object) => compareLuckBoards(api, sample, fixture, async (url: string) => {
            const select = new URL(url).searchParams.get('select');
            if (select) expect(select.split(',').sort()).toEqual(Object.keys(full).sort());
            return { status: 200, body: { count: 1, data: [select ? projection : full], next: null } };
        });
        expect((await check(full)).matched).toBe(true);
        expect((await check({ ...full, fumbles_off: full.fumbles_off + 1 })).matched).toBe(false);
        expect((await check({ ...full, luck_fumble_rec_pct_off_rank: -1 })).matched).toBe(false);
        expect((await check(fixture[0])).matched).toBe(false);
    }
});

test('CFB story markers must match the historical replay, including the overtime control', async () => {
    // summary rows from the 50-game Dec 22 replay of archived CFB play-by-play
    const replay = [
        { season: 2010, game_id: 302450005, n_periods: 3, periods_agree: false, pbp_partial: true },
        { season: 2007, game_id: 272580024, n_periods: 2, periods_agree: false, pbp_partial: true },
        { season: 2024, game_id: 401628333, n_periods: 5, periods_agree: true, pbp_partial: false },
    ];
    const { samples, routes } = FLAG_EVIDENCE['game-story-partial'];
    expect(routes).toEqual(replay.map(r => '/game/' + r.game_id));
    for (const [i, row] of replay.entries()) {
        const check = (data: unknown[]) => checkSample(api, samples![i], async () => ({ status: 200, body: { data } }));
        expect((await check([row])).status).toBe('pass');
        expect((await check([])).status).toBe('fail');
        expect((await check([{ ...row, pbp_partial: !row.pbp_partial }])).status).toBe('fail');
        expect((await check([{ ...row, periods_agree: !row.periods_agree }])).status).toBe('fail');
        expect((await check([{ ...row, n_periods: row.n_periods + 1 }])).status).toBe('fail');
    }
});
