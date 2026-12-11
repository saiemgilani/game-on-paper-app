import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { effectSentence, fmtEpa, scheduleEffect, shownSchedule, weightsCaption, type LedgerRow } from '../src/utils/scheduleEffect';
import { adjustedNote } from '../src/utils/methodNotes';

// B2/B3, 'cfb-schedule-effect': the Schedule Effect panel on real 2025 ledger rows (fixtures/README.md:
// team-adjustment-ledger-2025.json.gz). The season values the panel adds up to are checked against the published
// cfb_team_summaries_2025 net_adj_epa (read 2026-11-26), not against the rows' own column.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-adjustment-ledger-2025.json.gz', import.meta.url))).toString());
const rowsOf = (team: string): LedgerRow[] => fixture.rows.filter((r: LedgerRow) => String(r.team_id) === team);
const PUBLISHED = { '99': 0.139188, '61': 0.342839 }; // cfb_team_summaries_2025 net_adj_epa, 6 dp
// N2.3, 'nfl-schedule-effect': nfl-data stage 10's 2024 rows (fixtures/README.md: nfl-team-adjustment-ledger-2024.json.gz)
const nflFixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nfl-team-adjustment-ledger-2024.json.gz', import.meta.url))).toString());
const nflRowsOf = (team: string): LedgerRow[] => nflFixture.rows.filter((r: LedgerRow) => String(r.team_id) === team);
const NFL_PUBLISHED = { '12': 0.066978, '2': 0.222031 }; // nfl-data team_summaries_2024 net_adj_epa, 6 dp

describe('scheduleEffect on real NFL ledger rows (nfl-data stage 10, 2024)', () => {
    test.each(Object.entries(NFL_PUBLISHED))('team %s: raw + schedule is the published season Adj EPA/Play', (team, published) => {
        const e = scheduleEffect(nflRowsOf(team), nflFixture.events)!;
        expect(e.adjusted).toBeCloseTo(published, 6);
        expect(e.raw + e.schedule).toBeCloseTo(published, 6);
        expect(e.games).toBe(17);
        // every opponent is the other side of that game in the schedule rows (nfl.espn_schedule's shape: full names)
        const other = (r: LedgerRow) => {
            const g = nflFixture.events.find((x: any) => String(x.game_id) === String(r.game_id));
            return String(g.home_id) === String(r.opponent_id) ? g.home_team : g.away_team;
        };
        expect(e.rows.map((r) => r.opponent)).toEqual(e.rows.map(other));
        expect(e.rows.some((r) => /^\d+$/.test(r.opponent))).toBe(false); // never a bare team id
        expect(weightsCaption(e, 'nfl')).toContain('17 regular-season games');
    });
});

describe('scheduleEffect on real ledger rows', () => {
    test.each(Object.entries(PUBLISHED))('team %s: raw + schedule is the published season Adj EPA/Play', (team, published) => {
        const e = scheduleEffect(rowsOf(team), fixture.events)!;
        expect(e.raw + e.schedule).toBeCloseTo(published, 6);
        expect(e.adjusted).toBeCloseTo(published, 6);
        expect(e.games).toBe(rowsOf(team).length);
        // every opponent is the other side of that game in the schedule rows
        const other = (r: LedgerRow) => {
            const g = fixture.events.find((x: any) => String(x.game_id) === String(r.game_id));
            return String(g.home_id) === String(r.opponent_id) ? g.home_team : g.away_team;
        };
        expect(e.rows.map((r) => r.opponent).sort()).toEqual(rowsOf(team).map(other).sort());
    });

    test('LSU 2025: the schedule carries most of the value, and the drivers are the three largest schedule parts', () => {
        const e = scheduleEffect(rowsOf('99'), fixture.events)!;
        expect(e.schedule / e.adjusted).toBeGreaterThan(0.8);
        const parts = rowsOf('99').map((r) => Math.abs(r.schedule_contribution)).sort((a, b) => b - a).slice(0, 3);
        expect(e.drivers.map((d) => Math.abs(d.schedule_contribution))).toEqual(parts);
        expect(effectSentence('LSU', e)).toBe(`LSU's schedule adds 0.123 EPA/play: raw +0.016, adjusted +0.139.`);
        expect(effectSentence('X', { ...e, raw: 0.2, adjusted: 0.15, schedule: -0.05 })).toContain('takes away 0.050 EPA/play');
    });

    test('the shown schedule figure is the shown adjusted minus the shown raw, so the sentence adds up', () => {
        const e = scheduleEffect(rowsOf('99'), fixture.events)!;
        // the reviewed render: raw 0.2684 + schedule 0.0922 = 0.3606, printed raw +0.268 and adjusted +0.361; rounding
        // the schedule part on its own printed 0.092, one thousandth short of 0.361 − 0.268
        const off = { ...e, raw: 0.2684, schedule: 0.0922, adjusted: 0.3606 };
        expect(shownSchedule(off)).toBe(0.093);
        expect(effectSentence('Ohio State', off)).toBe(`Ohio State's schedule adds 0.093 EPA/play: raw +0.268, adjusted +0.361.`);
    });

    test('rows that do not add up to their season value, or none, draw nothing', () => {
        const broken = rowsOf('99').map((r, i) => (i === 0 ? { ...r, schedule_contribution: r.schedule_contribution + 0.01 } : r));
        expect(scheduleEffect(broken, fixture.events)).toBeNull();
        expect(scheduleEffect([], fixture.events)).toBeNull();
        expect(scheduleEffect(rowsOf('99').map((r, i) => (i === 1 ? { ...r, contribution: NaN } : r)), fixture.events)).toBeNull();
        expect(scheduleEffect(null)).toBeNull();
    });
});

describe('the ScheduleEffect panel', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const render = async (rows: LedgerRow[]) => {
        const { default: Panel } = await import('../src/components/team/ScheduleEffect.astro');
        return container.renderToString(Panel, { props: { team: 'LSU', rows, events: fixture.events } });
    };
    const renderNfl = async (rows: LedgerRow[]) => {
        const { default: Panel } = await import('../src/components/team/ScheduleEffect.astro');
        return container.renderToString(Panel, { props: { team: 'Kansas City', rows, events: nflFixture.events, league: 'nfl' } });
    };

    test('the college panel is the same with league="cfb" as with no league (the NFL change leaves it alone)', async () => {
        const { default: Panel } = await import('../src/components/team/ScheduleEffect.astro');
        const props = { team: 'LSU', rows: rowsOf('99'), events: fixture.events };
        const html = await container.renderToString(Panel, { props });
        expect(await container.renderToString(Panel, { props: { ...props, league: 'cfb' } })).toBe(html);
        // and it is still the college panel: the college note, college game links
        expect(html).toContain('fit with a home-field term in FBS vs FBS games');
        expect(html).not.toContain('regular season games');
        const games = [...html.matchAll(/href="([^"]*\/game\/[^"]*)"/g)].map((m) => m[1]);
        expect(games.length).toBe(3 + rowsOf('99').length);
        expect(games.every((h) => h.startsWith('/game/'))).toBe(true);
    });

    test('NFL: regular-season games, NFL game links and the NFL method note', async () => {
        const html = await renderNfl(nflRowsOf('12'));
        expect(html).toContain(`Averaged over ${nflRowsOf('12').length} regular-season games`);
        expect(html).not.toContain('FBS');
        expect(adjustedNote('nfl')).toContain('fit with a home-field term in regular season games');
        expect(html).toContain('fit with a home-field term in regular season games');
        const games = [...html.matchAll(/href="([^"]*\/game\/[^"]*)"/g)].map((m) => m[1]);
        // the three drivers and one link per table row, all to NFL game pages
        expect(games.length).toBe(3 + nflRowsOf('12').length);
        expect(games.every((h) => h.startsWith('/nfl/game/'))).toBe(true);
    });

    test('NFL: a row with no ESPN event id (some 1999 games) names the opponent without a link', async () => {
        // null the top driver's game, so the drivers list and the table both have to handle it
        const top = scheduleEffect(nflRowsOf('12'), nflFixture.events)!.drivers[0];
        const rows = nflRowsOf('12').map((r) => (r.game_id === top.game_id ? { ...r, game_id: null } : r));
        const e = scheduleEffect(rows, nflFixture.events)!;
        expect(e.drivers[0].game_id).toBeNull();
        expect(e.drivers[0].opponent).toBe(top.opponent); // named through another schedule row, not a bare id
        const html = await renderNfl(rows);
        expect(html).not.toContain('/game/null');
        const games = [...html.matchAll(/href="([^"]*\/game\/[^"]*)"/g)].map((m) => m[1]);
        expect(games.length).toBe(3 + rows.length - 2); // one driver link and one table link fewer
        const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect((body.match(/<tr>/g) ?? []).length).toBe(rows.length);
        const drivers = html.slice(html.indexOf('<ul'), html.indexOf('</ul>'));
        expect(drivers).toContain(top.opponent);
        expect(body).toContain(top.opponent);
    });

    test('a row whose game_id is not the schedule\'s id for that game is still named (13 NFL games 2003-2010)', () => {
        const rows = nflRowsOf('12').map((r, i) => (i === 0 ? { ...r, game_id: 999 } : r));
        const e = scheduleEffect(rows, nflFixture.events)!;
        const named = scheduleEffect(nflRowsOf('12'), nflFixture.events)!.rows.find((r) => r.game_id === nflRowsOf('12')[0].game_id)!.opponent;
        expect(e.rows.find((r) => r.game_id === 999)!.opponent).toBe(named);
        // an id the schedule has, but for another game (nflverse repeats some ids): still the right opponent
        const first = nflRowsOf('12')[0];
        const elsewhere = nflRowsOf('12').find((r) => String(r.opponent_id) !== String(first.opponent_id))!;
        const crossed = nflRowsOf('12').map((r, i) => (i === 0 ? { ...r, game_id: elsewhere.game_id } : r));
        const ce = scheduleEffect(crossed, nflFixture.events)!;
        expect(ce.rows.filter((r) => r.game_id === elsewhere.game_id).map((r) => r.opponent).sort())
            .toEqual([named, ce.rows.find((r) => r.opponent_id === elsewhere.opponent_id)!.opponent].sort());
    });

    test('renders the split, three drivers and one table row per game', async () => {
        const html = await render(rowsOf('99'));
        expect(html).toContain('id="schedule-effect"');
        expect(html).toMatch(/LSU(&#39;|')s schedule adds 0\.123 EPA\/play: raw \+0\.016, adjusted \+0\.139\./);
        expect((html.match(/<li>/g) ?? []).length).toBe(3);
        const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect((body.match(/<tr>/g) ?? []).length).toBe(rowsOf('99').length);
        expect(html).toContain(`Averaged over ${rowsOf('99').length} FBS games`);
        expect(html).toMatch(/id="schedule-effect-figures"[^>]*>Raw \+0\.016 → Schedule \+0\.123 → Adjusted \+0\.139</);
    });

    test('the driver list and the table\'s last column are one measure: each driver shows its row\'s value, same sign', async () => {
        const html = await render(rowsOf('99'));
        const e = scheduleEffect(rowsOf('99'), fixture.events)!;
        const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        const lastCell = (tr: string) => [...tr.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].at(-1)![1];
        const column = body.split('<tr>').slice(1).map(lastCell);
        // the column is the schedule part of each game, in schedule order (it used to print game_influence, the
        // leave-one-out move, which is a different number with the opposite sign for some games)
        expect(column).toEqual(e.rows.map((g) => fmtEpa(g.schedule_contribution)));
        expect(html).not.toContain('Game moved it');
        const items = [...html.matchAll(/<li>.*?<\/a>: ([^ ]+) \(raw/g)].map((m) => m[1]);
        expect(items).toEqual(e.drivers.map((d) => fmtEpa(d.schedule_contribution)));
        // the list is the column's three largest by size
        const bySize = e.rows.toSorted((a, b) => Math.abs(b.schedule_contribution) - Math.abs(a.schedule_contribution)).slice(0, 3);
        expect(items).toEqual(bySize.map((g) => fmtEpa(g.schedule_contribution)));
    });

    test('no rows, no panel', async () => {
        expect(await render([])).not.toContain('schedule-effect');
    });
});

const ledgerReads: unknown[][] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: fixture.events }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async (...a: unknown[]) => { ledgerReads.push(a); return rowsOf('99'); },
    retrieveTeamAdjustedBreakdowns: async () => [], // cfb-adjusted-breakdowns: no breakdowns row
    retrieveTeamSpecialTeamsPhase: async () => [], // cfb-special-teams-phase: no special-teams row
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }), // team-pass-direction: no pass attempts
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'LSU', name: 'Tigers', abbreviation: 'LSU', color: '461d7c', alternateColor: 'fdd023' }),
}));
const fakeAstro = (flag: boolean, nflFlag?: boolean) => ({
    params: { year: '2025', id: '99' },
    locals: { flagOverrides: { 'cfb-schedule-effect': flag, ...(nflFlag === undefined ? {} : { 'nfl-schedule-effect': nflFlag }) } } as any,
    url: new URL('https://gameonpaper.com/year/2025/team/99'), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-schedule-effect', () => {
    test('on: one ledger read for the team-season; off, or NFL with its own flag off: no read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        ledgerReads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(ledgerReads).toEqual([[2025, '99', 'cfb']]);
        expect(on.ledger).toHaveLength(rowsOf('99').length);
        ledgerReads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true, false), 'nfl');
        expect(ledgerReads).toEqual([]);
        expect(off.ledger).toBeNull();
        expect(nfl.ledger).toBeNull();
    });

    test('NFL: one read with nfl-schedule-effect on; none with it off, whatever the college flag says', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        ledgerReads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(false, true), 'nfl');
        expect(ledgerReads).toEqual([[2025, '99', 'nfl']]);
        expect(on.ledger).not.toBeNull();
        ledgerReads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(true, false), 'nfl');
        const cfb: any = await loadSeasonTeam(fakeAstro(false, true), 'cfb');
        expect(ledgerReads).toEqual([]);
        expect(off.ledger).toBeNull();
        expect(cfb.ledger).toBeNull();
    });

    test("NFL, a public viewer (no override, no preview): 'nfl-schedule-effect' is on, so the page reads the ledger", async () => {
        const { FLAGS } = await import('../src/utils/features');
        expect(FLAGS['nfl-schedule-effect']).toBe('on');
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        ledgerReads.length = 0;
        const pub: any = await loadSeasonTeam({ ...fakeAstro(false), locals: {} }, 'nfl');
        expect(ledgerReads).toEqual([[2025, '99', 'nfl']]);
        expect(pub.ledger).toHaveLength(rowsOf('99').length);
    });
});
