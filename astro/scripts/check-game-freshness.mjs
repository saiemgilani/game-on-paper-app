// Anonymous production check. No preview cookies, access tokens or cache busting.
import { compareGame, gameState, pageSample } from './lib/game-freshness.mjs';

const [league, ...ids] = process.argv.slice(2);
if (!['cfb', 'nfl'].includes(league) || !ids.length || !ids.every(id => /^\d{9}$/.test(id))) {
    console.error('Usage: node scripts/check-game-freshness.mjs cfb|nfl <ESPN game ID> [...]');
    process.exit(2);
}
const get = url => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
for (const id of ids) {
    const sport = league === 'nfl' ? 'nfl' : 'college-football';
    const summary = 'https://site.api.espn.com/apis/site/v2/sports/football/' + sport + '/summary?event=' + id;
    const path = (league === 'nfl' ? '/nfl' : '') + '/game/' + id;
    const state = async () => {
        const response = await get(summary);
        return response.ok ? gameState(await response.json(), id) : null;
    };
    try {
        const before = await state();
        const pages = [];
        for (let visit = 0; visit < 2; visit++) {
            const response = await get('https://gameonpaper.com' + path);
            pages.push(pageSample({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() }));
        }
        const after = await state();
        const result = compareGame(before, after, pages);
        console.log(JSON.stringify({ path, at: new Date().toISOString(), before, pages, after, result }));
        if (result !== 'scores match') process.exitCode = 1;
    } catch {
        console.error(JSON.stringify({ path, result: 'request failed' }));
        process.exitCode = 1;
    }
}
