// Read-only reproduction. Run in astro with SDV_AUTH_TOKEN set, or pass a directory
// of captured API responses named <schema>-<season>.json for an offline replay.
// node scripts/fit-poe-talent.mjs [directory] (Node 22.23+ or 24).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { poeTalent } from '../src/utils/poeTalent.ts';

const folder = process.argv[2];
const token = process.env.SDV_AUTH_TOKEN;
if (!folder && !token) throw new Error('Provide local captures or SDV_AUTH_TOKEN');
const key = r => r.person_id + '/' + r.team_id;
const total = (rows, value) => rows.reduce((sum, row) => sum + value(row), 0);
const rate = r => 100 * r.poe / r.attempts;

async function read(schema, season) {
    if (folder) return JSON.parse(await readFile(join(folder, schema + '-' + season + '.json'), 'utf8'));
    const query = new URLSearchParams({
        season: String(season), level: 'player', limit: '10000',
        select: 'season,level,person_id,team_id,games,attempts,poe,poe_se',
    });
    const res = await fetch('https://data.sportsdataverse.org/v1/' + schema + '/shot_quality_season?' + query, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(schema + ' ' + season + ' HTTP ' + res.status);
    return res.json();
}

async function stints(schema, season) {
    const { data, count, next } = await read(schema, season);
    const positive = n => Number.isSafeInteger(n) && n > 0;
    if (!Array.isArray(data) || !data.length || data.length >= 10000 || data.length !== count || next !== null ||
        data.some(r => r?.season !== season || r.level !== 'player' || !positive(r.person_id) ||
            (r.team_id !== 0 && !positive(r.team_id)) || !positive(r.games) || !positive(r.attempts) || r.games > r.attempts ||
            !Number.isFinite(r.poe) || !Number.isFinite(r.poe_se) || r.poe_se <= 0) ||
        new Set(data.map(key)).size !== count) throw new Error('Check ' + schema + ' ' + season + ' player coverage');
    // The WNBA 2025 feed has one unattributed single attempt. No team to match.
    const assigned = data.filter(r => r.team_id !== 0);
    if (assigned.length < count) console.warn({ schema, season, unassigned: count - assigned.length });
    return assigned;
}

for (const [league, schema] of Object.entries({ nba: 'nba_stats', wnba: 'wnba_stats', mbb: 'mbb', wbb: 'wbb' })) {
    const fit = [];
    for (const season of [2022, 2023, 2024]) fit.push(...await stints(schema, season));
    // Method of moments. Remove expected make/miss variance from the observed
    // second moment, weighting stints by FGA to target a typical attempt.
    const attempts = total(fit, r => r.attempts);
    const prior = total(fit, r => 10000 * (r.poe ** 2 - r.poe_se ** 2) / r.attempts) / attempts;
    if (!(prior > 0)) throw new Error('No positive prior variance in ' + league);

    // Holdout. Match returning player/team stints only and weight by next-year FGA.
    const first = await stints(schema, 2025);
    const second = new Map((await stints(schema, 2026)).map(r => [key(r), r]));
    const matched = first.filter(r => second.has(key(r)));
    const weight = total(matched, r => second.get(key(r)).attempts);
    if (!weight) throw new Error('No matched stints in ' + league);
    const rmse = predict => Math.sqrt(total(matched, r => {
        const next = second.get(key(r));
        return next.attempts * (predict(r) - rate(next)) ** 2;
    }) / weight);
    const adjusted = r => {
        const result = poeTalent(league, r);
        const expected = rate(r) * prior / (prior + (100 * r.poe_se / r.attempts) ** 2);
        if (result == null || Math.abs(result - expected) > 1e-6) throw new Error('Review fitted prior for ' + league + ': ' + prior);
        return result;
    };
    console.log({ league, stints: fit.length, attempts, prior, matched: matched.length, weight,
        rawRmse: rmse(rate), adjustedRmse: rmse(adjusted), zeroRmse: rmse(() => 0) });
}
