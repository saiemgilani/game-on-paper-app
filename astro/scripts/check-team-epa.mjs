// Read-only release proof. Compare the production calculation with independent
// per-team sums, including every prefix, using the real game boxes and schedule.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const { values: { history } } = parseArgs({ options: { history: { type: 'boolean' } } });

const token = process.env.SDV_AUTH_TOKEN;
if (!token?.trim()) throw new Error('SDV_AUTH_TOKEN required');
const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false },
});
let teamTimeline;
try {
    ({ teamTimeline } = await vite.ssrLoadModule('/src/utils/teamEpa.ts'));
} finally { await vite.close(); }

async function rows(league, table, year, fields) {
    const url = new URL(`https://data.sportsdataverse.org/v1/${league}/${table}`);
    url.search = new URLSearchParams({ season: String(year), limit: '10000', select: fields }).toString();
    const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    assert.equal(response.status, 200, `${league}/${table} ${year} HTTP ${response.status}`);
    const { data, count, next } = await response.json();
    assert.ok(Array.isArray(data) && data.length && data.length < 10000 && count === data.length && !next, 'Incomplete season');
    return data;
}

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
function verify(league, team, schedule, boxes, from, to, window) {
    const finals = schedule.filter(g => g.completed === true && [2, 3].includes(g.season_type_id)
        && [g.home_id, g.away_id].includes(team) && date.format(new Date(g.start_date)) >= from && date.format(new Date(g.start_date)) <= to)
        .sort((a, b) => Date.parse(a.start_date) - Date.parse(b.start_date) || a.game_id - b.game_id);
    const { games, totals, missing } = teamTimeline(schedule, boxes, team, from, to);
    const counts = league === 'cfb' ? [15, 1, 7, 13] : [21, 1, 12, 17];
    assert.equal(finals.length, counts[['season', 'postseason', 'crossover', 'history'].indexOf(window)], 'Unexpected final count');
    // These two December captures lacked both boxes. Validate a repaired game
    // like any other, but never accept a new omission or an incomplete pair.
    const gap = league === 'cfb' ? 273210333 : 270906011;
    const absent = window === 'history' && !boxes.some(row => row.game_id === gap);
    if (window === 'history') assert.ok(finals.some(game => game.game_id === gap), 'Missing historical schedule control');
    assert.deepEqual(missing.map(row => row.id), absent ? [gap] : []);
    const expected = finals.filter(game => !absent || game.game_id !== gap);
    if (window === 'postseason') assert.ok(expected.every(g => g.season_type_id === 3));
    if (window === 'crossover') assert.equal(new Set(expected.map(g => g.year)).size, 2);
    assert.deepEqual(games.map(g => g.id), expected.map(g => g.game_id));
    const prefix = [];
    for (const [i, game] of expected.entries()) {
        const pair = boxes.filter(row => row.game_id === game.game_id);
        assert.equal(pair.length, 2);
        const [own, opponent] = pair.sort((a, b) => Number(b.pos_team_id === team) - Number(a.pos_team_id === team));
        assert.equal(own.pos_team_id, team);
        assert.equal(opponent.pos_team_id, game.home_id === team ? game.away_id : game.home_id);
        assert.equal(games[i].date, date.format(new Date(game.start_date)));
        prefix.push({ offense: own.EPA_overall_offense, defense: -opponent.EPA_overall_offense,
            pass: own.EPA_passing_overall, rush: own.EPA_rushing_overall,
            special: own.EPA_special_teams - opponent.EPA_special_teams });
        for (const metric of Object.keys(prefix[i])) {
            assert.ok(Number.isFinite(prefix[i][metric]));
            assert.equal(games[i].values[metric], prefix[i][metric]);
            const sum = prefix.reduce((s, row) => s + row[metric], 0);
            assert.equal(games[i].running[metric], sum);
            if (i === expected.length - 1) assert.equal(totals[metric], sum);
        }
    }
    const coverage = window === 'history' ? { finals: finals.length, excluded: missing.map(row => row.id) } : {};
    console.log(JSON.stringify({ league, team, window, from, to, games: games.length, ...coverage, totals }));
    if (missing.length) process.exitCode = 1;
}

for (const [league, team] of [['cfb', 333], ['nfl', 17]]) {
    const schedule = [], boxes = [];
    for (const year of history ? [2007] : [2025, 2026]) {
        const [games, stats] = await Promise.all([
            rows(league, league === 'cfb' ? 'schedule' : 'espn_schedule', year,
                'game_id,start_date,completed,season_type_id,home_id,home_team,away_id,away_team'),
            rows(league, 'adv_team', year,
                'game_id,pos_team_id,EPA_overall_offense,EPA_passing_overall,EPA_rushing_overall,EPA_special_teams'),
        ]);
        schedule.push(...games.map(g => ({ ...g, year })));
        boxes.push(...stats);
    }
    if (history) {
        verify(league, league === 'cfb' ? 333 : 11, schedule, boxes, '2007-07-01', '2008-06-30', 'history');
        continue;
    }
    verify(league, team, schedule, boxes, '2025-08-01', '2026-02-28', 'season');
    verify(league, team, schedule, boxes, ...(league === 'cfb' ? ['2025-12-29', '2026-01-04'] : ['2026-01-05', '2026-01-11']), 'postseason');
    verify(league, team, schedule, boxes, '2025-12-01', '2026-09-30', 'crossover');
}
