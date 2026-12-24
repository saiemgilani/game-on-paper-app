// Read-only diagnosis for basketball E1 freshness warnings. Never changes a flag grade.
import { expectedSeason } from './lib/flag-evidence-checks.mjs';
import { seasonContext, seasonReport } from './lib/basketball-season-report.mjs';

const token = process.env.SDV_AUTH_TOKEN;
if (!token?.trim()) {
    console.error('Set SDV_AUTH_TOKEN before running the basketball checks.');
    process.exit(2);
}
const asOf = new Date();
let code = 0;

async function get(path) {
    try {
        const res = await fetch('https://data.sportsdataverse.org/v1/' + path, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        return { status: res.status, body: res.ok ? await res.json() : null };
    } catch { return { status: null, body: null }; }
}

const meta = (await get('meta')).body?.datasets;
for (const league of ['nba', 'wnba', 'mbb', 'wbb']) {
    const current = expectedSeason(league, asOf);
    const prior = await seasonReport(league, current - 1, current, meta, get);
    const latest = await seasonReport(league, current, current, meta, get);
    for (const report of [latest, prior]) {
        const { season, regular, postseason: result, sources, incomplete } = report;
        const context = report.control ? undefined : seasonContext(latest, prior);
        if (incomplete) code = 2;
        const states = [result.state, regular.ncaa_rapm, regular.coach_seasons];
        if (states.includes('missing')) code = Math.max(code, 1);
        if (states.includes('unavailable')) code = 2;
        console.log(JSON.stringify({ asOf: asOf.toISOString(), league, season, regular, postseason: result, sources, context }));
    }
}
process.exitCode = code;
