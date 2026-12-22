// Anonymous production check. No preview cookies, access tokens or cache busting.
import { compareGame, gameState, liveGameIds, pageSample } from './lib/game-freshness.mjs';

const [league, ...requested] = process.argv.slice(2);
const sports = { cfb: 'football/college-football', nfl: 'football/nfl', nba: 'basketball/nba' };
const live = requested.length === 1 && requested[0] === '--live';
if (!Object.hasOwn(sports, league) || !requested.length || (!live && !requested.every(id => /^\d{9}$/.test(id)))) {
    console.error('Usage: node scripts/check-game-freshness.mjs cfb|nfl|nba <ESPN game ID> [...] or --live');
    process.exit(2);
}
const get = url => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
const espn = 'https://site.api.espn.com/apis/site/v2/sports/' + sports[league];
let ids = requested;
if (live) {
    const board = await get(espn + '/scoreboard').then(r => r.ok ? r.json() : null).catch(() => null);
    ids = liveGameIds(board);
    if (!ids?.length) {
        console.log(JSON.stringify({ league, at: new Date().toISOString(), result: ids ? 'no live games' : 'scoreboard unavailable' }));
        process.exit(1);
    }
}
for (const id of ids) {
    const summary = espn + '/summary?event=' + id;
    const path = (league === 'cfb' ? '' : '/' + league) + '/game/' + id;
    const state = async () => {
        const response = await get(summary);
        return response.ok ? gameState(await response.json(), id) : null;
    };
    try {
        const before = await state();
        const pages = [];
        for (let visit = 0; visit < 2; visit++) {
            const response = await get('https://gameonpaper.com' + path);
            pages.push(pageSample({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() }, path));
        }
        const after = await state();
        const result = live && before?.state === 'post' ? 'game ended before check' : compareGame(before, after, pages);
        console.log(JSON.stringify({ path, at: new Date().toISOString(), before, pages, after, result }));
        if (result !== 'scores match') process.exitCode = 1;
    } catch {
        console.error(JSON.stringify({ path, result: 'request failed' }));
        process.exitCode = 1;
    }
}
