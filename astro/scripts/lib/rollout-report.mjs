// A diagnostic summary only. A new load or deployment invalidates the comparison.
import { publicationHealth } from './evidence-health.mjs';

const boards = ['drive_scripting', 'players', 'position_group_tackles', 'position_groups',
    'st_blocks', 'st_kickers', 'st_punters', 'st_returners', 'st_team', 'tackles', 'teams']
    .map(name => 'usage_' + name);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const timestamp = s => typeof s === 'string' && Number.isFinite(Date.parse(s))
    ? new Date(s).toISOString() : null;

export function rolloutReport(build, index, rows, credits, now = Date.now()) {
    if (!/^[a-f0-9]{40}-\d+$/.test(build)) throw new Error('Supply the observed production app_version');
    const season = rows[0]?.season;
    if (!Number.isInteger(season) || season < 1999 || season > 9999 ||
        credits?.read !== 'nfl/usage_players?season=' + season ||
        rows.length !== boards.length || rows.some(row => row.season !== season) ||
        !boards.every(key => rows.some(row => row.table === key))) {
        throw new Error('Supply all eleven usage results and the corresponding season credit check');
    }
    const health = index ? publicationHealth(index, build, now) : null;
    const performance = { pass: 0, warn: 0, fail: 0, other: 0 };
    for (const card of Object.values(index?.flags ?? {})) {
        const grade = card?.statuses?.E3;
        if (grade === 'pass' || grade === 'warn' || grade === 'fail') performance[grade]++;
        else performance.other++;
    }
    // Never include upstream errors, player records, identities, URLs or environment values.
    const releases = rows.map(row => ({
        table: row.table, published: timestamp(row.published), loaded: timestamp(row.ingested),
        digest: typeof row.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(row.digest) ? row.digest : null,
        release: count(row.release), served: count(row.served), missing: count(row.missing),
        extra: count(row.extra), changed: count(row.changed), parity: row.passed === true,
    }));
    return {
        observed: build, evidence: health ? { ...health, performance } : null,
        season, completedGames: count(credits.completedGames), excludedGames: count(credits.excludedGames),
        creditCheck: credits.status === 'pass' ? 'pass' : 'investigate',
        credits: {
            extra: count(credits.extra), missing: count(credits.missing), changed: count(credits.changed),
            missingGames: count(credits.missingGames), partialGames: count(credits.partialGames),
            unexpectedGames: count(credits.unexpectedGames),
        },
        releases,
    };
}
