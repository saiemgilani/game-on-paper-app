// Read-only preflight for the basketball play-order migration. No credentials or response bodies in reports.
import { verifyFinal, orderedCurve, matchesStory } from './lib/basketball-order.mjs';

const token = process.env.SDV_AUTH_TOKEN;
if (!token) throw new Error('SDV_AUTH_TOKEN required');
const samples = [['nba', 2027, 401909281], ['wnba', 2026, 401918310], ['mbb', 2026, 401804830], ['wbb', 2026, 401804834]];
for (const [league, season, game] of samples) {
    async function read(table, columns) {
        const id = table === 'schedule' ? 'id' : 'game_id';
        const url = `https://data.sportsdataverse.org/v1/${league}/${table}?${id}=${game}&season=${season}&select=${id},${columns}&limit=2000`;
        const result = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!result.ok) return { http: result.status };
        const body = await result.json();
        const rows = body?.data;
        if (!Array.isArray(rows) || !rows.length || body.next !== null || rows.length >= 2000 || rows.length !== body.count ||
            rows.some(row => row?.[id] !== game)) return { http: result.status };
        return { http: result.status, rows };
    }
    try {
        const columns = 'game_play_number,home_score,away_score';
        const baseline = await read('pbp', columns);
        const ordered = await read('pbp', columns + ',order_index');
        const wp = await read('play_wp', 'game_play_number,home_win_prob,wp_delta');
        const schedule = await read('schedule', 'status_type_completed,home_score,away_score');
        const result = baseline.rows && ordered.rows && wp.rows && schedule.rows?.length === 1 &&
            ordered.rows.length === baseline.rows.length
            ? verifyFinal(schedule.rows[0], ordered.rows, wp.rows, baseline.rows)
            : { passed: false, reason: 'missing or incomplete game data' };
        const curve = result.passed ? orderedCurve(schedule.rows[0], ordered.rows, wp.rows) : null;
        const summary = await read('game_story_summary', 'home_score,away_score,n_periods,periods_agree');
        const periods = await read('game_story_periods', 'period,home_pts,away_pts,home_cum,away_cum');
        const moment = await read('game_story_moment', 'rule,wpa,order');
        const story = result.passed && matchesStory(schedule.rows[0], wp.rows, summary.rows, periods.rows, moment.rows);
        const passed = result.passed && curve === true && story;
        console.log(JSON.stringify({ league, season, game, baseline: baseline.http, ordered: ordered.http, wp: wp.http,
            schedule: schedule.http, ...result, curve, story, passed }));
        if (!passed) process.exitCode = 1;
    } catch {
        console.error(JSON.stringify({ league, season, game, passed: false, reason: 'request or response failed' }));
        process.exitCode = 1;
    }
}
