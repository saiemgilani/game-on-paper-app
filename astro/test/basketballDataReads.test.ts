// Exercise the real query and response validators, including the strict error
// path. Only the network boundary is replaced with the original captures.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, vi } from 'vitest';
import { retrievePlayerEpv, retrievePlayerWar } from '../src/resources/playerWar';
import { retrieveTeamSims } from '../src/resources/bracketology';
import { retrieveGameFlow } from '../src/resources/gameFlow';
import { InvalidPayload, type Row } from '../src/resources/sdv/response';
import { coachBoardCheck } from '../src/resources/sdv/coachChecks';
import { bballCoachSelect } from '../src/utils/bballCoaches';
import { BASKETBALL_LEAGUES } from '../src/utils/league';

const capture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + name + '.json.gz', import.meta.url))).toString());
const players = capture('player-war');
let mapping: Row[] = [];
let page: { data: Row[]; count: number; next: string | null };
const reply = (data: Row[], next: string | null = null) => { page = { data, count: data.length, next }; };

vi.mock('../src/utils/telemetry', async orig => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const table = new URL(url).pathname.split('/').at(-1);
        if (table === 'meta') return Response.json({});
        if (table === 'schedule_crosswalk' || table === 'ncaa_player_box') return Response.json({ data: mapping });
        return Response.json(page);
    },
}));

async function checkPlayer(read: () => Promise<unknown>, row: Row, metric: string) {
    reply([row]);
    expect(await read()).toEqual([row]);
    reply([]);
    expect(await read()).toEqual([]);
    for (const patch of [{ season: Number(row.season) - 1 }, { player_id: Number(row.player_id) + 1 }, { [metric]: 'invalid' }]) {
        reply([{ ...row, ...patch }]);
        await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
    }
    reply([row, row]);
    await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
    reply([row]);
    page.count = 2;
    await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
    reply([row], 'more');
    await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
}

test('WAR belongs to exactly the requested player-season, including text college IDs', async () => {
    for (const league of BASKETBALL_LEAGUES) {
        for (const row of players[league === 'mbb' || league === 'wbb' ? league + 'Team' : league]) {
            await checkPlayer(() => retrievePlayerWar(league, row.season, Number(row.player_id)), row, 'war');
        }
    }
});

test('a traded player retains own-event value when the EPV sample and rank are invalid', async () => {
    const { season, player_id, season_row: [row] } = players.epvProof.find((p: { season_row: Row[] }) => p.season_row[0].teams === 2);
    reply([{ ...row, games: 0.5, own_actions: -1, epv_own_rank: 0 }]);
    const [result] = await retrievePlayerEpv('nba', season, Number(player_id));
    expect(result).toMatchObject({ games: null, own_actions: null, epv_own_rank: null, epv_own_pct: null, epv_own: row.epv_own });
});

test('a contradictory on-court EPV is withheld without replacing the producer value', async () => {
    for (const { league, season, player_id, season_row: [row] } of players.epvProof) {
        reply([{ ...row, epv_on: row.epv_on + 1 }]);
        const [result] = await retrievePlayerEpv(league, season, Number(player_id));
        expect(result).toMatchObject({ epv_on: null, epv_own: row.epv_own, games: row.games });
    }
});

test('EPV accepts a traded player once and rejects repeated or mismatched season summaries', async () => {
    for (const { league, season, player_id, season_row } of players.epvProof) {
        await checkPlayer(() => retrievePlayerEpv(league, season, Number(player_id)), season_row[0], 'epv_own');
    }
});

test('Boston projections allow gaps between real dates but not duplicate, inverted or rolled-over dates', async () => {
    const days = JSON.parse(readFileSync(new URL('./fixtures/odds-history-bos-2026.json', import.meta.url)).toString());
    const read = () => retrieveTeamSims('nba', 2026, 1610612738, ['proj_wins']);
    reply(days);
    expect(await read()).toEqual(days);
    reply([]);
    expect(await read()).toEqual([]);
    const [first, second] = days;
    for (const rows of [[first, first], [second, first], [{ ...first, as_of_date: '2026-02-29' }], [{ ...first, as_of_date: null }]]) {
        reply(rows);
        await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
    }
    reply(days, 'more');
    await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
});

test.each(['nba-401909088', 'nba-401909834', 'wnba-401856902', 'mbb-401823353', 'wbb-401812873'])(
    '%s game flow resolves opposite sides exactly once, in either order', async name => {
        const { league, season, espnGameId, resolve, schedule, flow } = capture('game-flow-' + name);
        mapping = resolve;
        const read = () => retrieveGameFlow(league, season, espnGameId, Number(schedule[0].home_id), Number(schedule[0].away_id));
        const [home, away] = flow;
        reply([away, home]);
        expect(await read()).toMatchObject({ home, away });
        reply([home]);
        expect(await read()).toMatchObject({ home, away: null });
        reply([{ ...home, opp_team_id: null }]);
        if (league === 'mbb' || league === 'wbb') expect(await read()).toMatchObject({ home: { team_id: home.team_id }, away: null });
        else await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        for (const patch of [{ opp_team_id: null }, { game_id: away.game_id + '0' }, { is_home: true }, { opp_team_id: away.team_id }, { team_id: home.team_id }]) {
            reply([home, { ...away, ...patch }]);
            await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        }
        // Each side still partitions the full game, but they disagree about who led.
        const shifted = { ...away, lead_sec: away.lead_sec + 1, trail_sec: away.trail_sec - 1 };
        for (const pair of [[home, shifted], [shifted, home], [home, { ...away, lead_sec: null, tied_sec: away.tied_sec + 1 }]]) {
            reply(pair);
            await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        }
        reply([home, { ...away, trail_sec: away.trail_sec + 1e-9 }]);
        expect(await read()).toMatchObject({ home });
        // Keep partially populated stats, but reject contradictions on a known measure.
        reply([{ ...home, lead_sec: null, pts: null, stops: null }, away]);
        expect(await read()).toMatchObject({ home: { pts: null }, away });
        for (const patch of [
            { pts: home.pts + 1 }, { opp_pts: home.opp_pts + 1 },
            { runs_10: home.runs_10 + 1 }, { opp_runs_10: home.opp_runs_10 + 1 },
            { lead_changes: home.lead_changes + 1 }, { largest_lead: home.largest_lead + 1 },
        ]) {
            for (const rows of [[{ ...home, ...patch }, away], [away, { ...home, ...patch }]]) {
                reply(rows);
                await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
            }
        }
        for (const patch of [{ lead_sec: home.lead_sec + 1 }, { tied_sec: -1 }, { game_seconds: 0 },
            { stops: home.def_poss + 1 }, { def_poss: 1.5 }, { lead_pct: 1.1 }, { avg_wp: -0.1 }]) {
            reply([{ ...home, ...patch }]);
            await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        }
        reply([home, home]);
        await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        reply([home]);
        page.count = flow.length;
        await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
        reply(flow, 'more');
        await expect(read()).rejects.toBeInstanceOf(InvalidPayload);
    });

test('coach metric ranks and their percentiles travel together, including ties and partial careers', () => {
    const boards = { ...capture('bball-coaches-2025'), ...capture('bball-college-coaches-2025') };
    for (const league of BASKETBALL_LEAGUES) {
        const board = boards[league];
        for (const season of [null, board.season]) {
            const data: Row[] = season === null ? board.careers : board.seasons;
            const check = coachBoardCheck(season, 500, bballCoachSelect(season === null));
            expect(check({ data, count: data.length, next: null })).toBe(true);
            const ranked = data.find(r => r.win_pct_rank != null)!;
            for (const patch of [{ win_pct_rank: 0 }, { win_pct_pct: 101 }, { win_pct_rank: null }, { win_pct_pct: null },
                { win_pct: 'invalid' }, { win_pct: null }]) {
                expect(check({ data: [{ ...ranked, ...patch }], count: 1, next: null })).toBe(false);
            }
        }
    }
});
