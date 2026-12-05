// What a local build's KV and R2 hold for the flag evidence job (scripts/flag-evidence.mjs): synthetic rows, written by
// scripts/seed-local-stores.mjs into the local preview's own stores before it serves, so the pages that read them
// (the prediction tracker, the Pro odds board, a Pro and Plus sign-in) render content and are graded instead of left
// not measured. Fixtures only: made up here from the clock and fixed strings, never read from production KV or R2,
// and no real person (the address is on the reserved .test domain). The formats are the site's own:
//   SESSION    pred:v1:<league>:<season>:<id>   metadata = utils/predictions.ts PredictionRecord
//   SESSION    pro:ent:<email>                  utils/pro.ts StoredEntitlement
//   SESSION    plus:teams:<email>:<league>      resources/plus.ts, ESPN team ids
//   PRO_BUCKET pro/odds/odds.json               utils/proOdds.ts OddsBoard

/** the fixture viewer: flag-evidence.mjs mints its gop_pro cookie on a local build */
export const FIXTURE_EMAIL = 'flag-evidence@example.test';

/**
 * The manifest sources (src/utils/flagEvidence.ts `sources`) the fixtures fill: a local build grades a page that reads
 * only these like any other (flag-evidence-checks.mjs localStores). Each must match a manifest entry's text exactly.
 */
export const SEEDED_SOURCES = [
    'KV: pred:v1: (the 30-minute pregame snapshot)',
    'R2: pro/odds/odds.json (gop-pro odds.py)',
    // 'pro's own route is /pricing, which reads neither store; /pro/odds reads the odds file and the entitlement row
    'R2: PRO_BUCKET (gop-pro files)',
    'KV: entitlements',
    'KV: saved teams',
];

const DAY = 86_400_000;

function prediction(now, season, n, { settled }) {
    const kickoff = now + (settled ? -2 : 2) * DAY + n * 3_600_000;
    return {
        v: 1, league: 'cfb', season, seasonType: 2, week: 14, gameId: String(900_000_000 + n),
        kickoff: new Date(kickoff).toISOString(),
        home: { id: String(n * 2 + 1), abbr: `HM${n}` }, away: { id: String(n * 2 + 2), abbr: `AW${n}` }, neutral: false,
        margin: 3.5 - n, pHome: 0.6 - n * 0.05, basis: season, at: kickoff - DAY,
        ...(settled ? { final: { home: 24 + n, away: 20, at: kickoff + 4 * 3_600_000 } } : {}),
    };
}

function oddsBoard(now) {
    const book = (name, away, home) => ({
        book: name, updated: new Date(now - 3_600_000).toISOString(), away_price: away, home_price: home,
        hold: 0.045, away_fair: 0.38, home_fair: 0.62, note: null,
    });
    return {
        snapshot: new Date(now - 3_600_000).toISOString(), rendered: new Date(now).toISOString(),
        headlines: ['Fixture board for the flag evidence job'], limits: ['Synthetic prices, not a market'],
        leagues: [{
            key: 'cfb', name: 'College Football', games: [{
                id: 'fixture-1', start: new Date(now + 2 * DAY).toISOString(), away: 'Away Fixture', home: 'Home Fixture',
                consensus: { away: 0.38, home: 0.62 },
                best: { away: { book: 'Book A', price: 150, edge: 0.02 }, home: { book: 'Book B', price: -160, edge: -0.005 } },
                best_hold: 0.035, crossed: false, books: [book('Book A', 150, -175), book('Book B', 140, -160)],
            }],
        }],
    };
}

/**
 * { kv: [{ key, value, metadata? }] for SESSION, r2: [{ key, body }] for PRO_BUCKET } at `now` (epoch ms). `season` is
 * the one /predictions opens on, utils/constants.ts CURRENT_YEAR (the seed script reads it from there).
 */
export function localStoreFixtures(season, now = Date.now()) {
    const preds = [prediction(now, season, 1, { settled: true }), prediction(now, season, 2, { settled: true }), prediction(now, season, 3, { settled: false })];
    return {
        kv: [
            ...preds.map((r) => ({ key: `pred:v1:cfb:${season}:${r.gameId}`, value: JSON.stringify(r), metadata: r })),
            { key: `pro:ent:${FIXTURE_EMAIL}`, value: JSON.stringify({ tier: 'pro', expires: new Date(now + 30 * DAY).toISOString() }) },
            { key: `plus:teams:${FIXTURE_EMAIL}:cfb`, value: JSON.stringify(['1', '2']) },
        ],
        r2: [{ key: 'pro/odds/odds.json', body: JSON.stringify(oddsBoard(now)) }],
    };
}
