// What a local build's KV and R2 hold for the flag evidence job (scripts/flag-evidence.mjs): synthetic rows, written by
// scripts/seed-local-stores.mjs into the local preview's own stores before it serves, so the pages that read them
// (the prediction tracker and the Pro odds board, read by a fixture Pro viewer) render content and are graded instead
// of left not measured. Fixtures only: made up here from the clock and fixed strings, never read from production KV or R2,
// and no real person (the address is on the reserved .test domain). The formats are the site's own:
//   SESSION    pred:v1:<league>:<season>:<id>   metadata = utils/predictions.ts PredictionRecord
//   SESSION    pro:ent:<email>                  utils/pro.ts StoredEntitlement
//   PRO_BUCKET pro/odds/odds.json               utils/proOdds.ts OddsBoard
//   PRO_BUCKET honors/cfb-all-conference.json   utils/allConference.ts AllConferenceData

import { createHmac } from 'node:crypto';

/** the fixture viewer: flag-evidence.mjs mints its gop_pro cookie on a local build */
export const FIXTURE_EMAIL = 'flag-evidence@example.test';

/** src/utils/pro.ts mintProCookie, in node: `v1.<expiry>.<b64url email>.<hmac>` (test/localStoreFixtures.test.ts) */
export function mintProCookie(email, secret, nowS = Math.floor(Date.now() / 1000), ttlS = 6 * 60 * 60) {
    const expiry = nowS + ttlS;
    return `v1.${expiry}.${Buffer.from(email).toString('base64url')}.${createHmac('sha256', secret).update(`gop-pro:${expiry}:${email}`).digest('hex')}`;
}

/**
 * The manifest sources (src/utils/flagEvidence.ts `sources`) the fixtures fill, and only those: a local build grades a
 * page that reads only these like any other (flag-evidence-checks.mjs localStores). Each must match a manifest entry's
 * text exactly. Not listed, so still not measured: 'R2: PRO_BUCKET (gop-pro files)' (only odds.json is seeded),
 * 'KV: entitlements' (one test viewer's row is not every viewer's) and 'KV: saved teams' (not seeded).
 */
export const SEEDED_SOURCES = [
    'KV: pred:v1: (the 30-minute pregame snapshot)',
    'R2: pro/odds/odds.json (gop-pro odds.py)',
    'R2: PRO_BUCKET honors/cfb-all-conference.json (Wikipedia, CC BY-SA 4.0)',
];

const DAY = 86_400_000;

// margin and pHome agree as the site's own buildPrediction makes them: pHome = calculatePredictedWinProb(margin, 'cfb'),
// the normal CDF at margin / 17.1504 (test/localStoreFixtures.test.ts checks it), so the tracker's pick and its Brier
// score read the same game
const PICKS = { 1: { margin: 7, pHome: 0.6584 }, 2: { margin: -3, pHome: 0.4306 }, 3: { margin: 3.5, pHome: 0.5809 } };

function prediction(now, season, n, { settled }) {
    const kickoff = now + (settled ? -2 : 2) * DAY + n * 3_600_000;
    return {
        v: 1, league: 'cfb', season, seasonType: 2, week: 14, gameId: String(900_000_000 + n),
        kickoff: new Date(kickoff).toISOString(),
        home: { id: String(n * 2 + 1), abbr: `HM${n}` }, away: { id: String(n * 2 + 2), abbr: `AW${n}` }, neutral: false,
        ...PICKS[n], basis: season, at: kickoff - DAY,
        ...(settled ? { final: { home: 24 + n, away: 20, at: kickoff + 4 * 3_600_000 } } : {}),
    };
}

// utils/proOdds.ts implied(): American odds -> the book's implied chance, margin included
const implied = (price) => (price > 0 ? 100 / (price + 100) : -price / (-price + 100));
const hold = (away, home) => implied(away) + implied(home) - 1;
const fair = (away, home) => implied(away) / (implied(away) + implied(home));

function oddsBoard(now) {
    // every derived number (hold, fair, consensus, edge) comes from the prices, by utils/proOdds.ts's definitions
    const prices = [['Book A', 150, -175], ['Book B', 140, -160]];
    const books = prices.map(([name, away, home]) => ({
        book: name, updated: new Date(now - 3_600_000).toISOString(), away_price: away, home_price: home,
        hold: hold(away, home), away_fair: fair(away, home), home_fair: 1 - fair(away, home), note: null,
    }));
    const cAway = books.reduce((s, b) => s + b.away_fair, 0) / books.length;
    const bestAway = books.reduce((a, b) => (implied(b.away_price) < implied(a.away_price) ? b : a));
    const bestHome = books.reduce((a, b) => (implied(b.home_price) < implied(a.home_price) ? b : a));
    return {
        snapshot: new Date(now - 3_600_000).toISOString(), rendered: new Date(now).toISOString(),
        headlines: ['Fixture board for the flag evidence job'], limits: ['Synthetic prices, not a market'],
        leagues: [{
            key: 'cfb', name: 'College Football', games: [{
                id: 'fixture-1', start: new Date(now + 2 * DAY).toISOString(), away: 'Away Fixture', home: 'Home Fixture',
                consensus: { away: cAway, home: 1 - cAway },
                best: {
                    away: { book: bestAway.book, price: bestAway.away_price, edge: cAway - implied(bestAway.away_price) },
                    home: { book: bestHome.book, price: bestHome.home_price, edge: 1 - cAway - implied(bestHome.home_price) },
                },
                best_hold: hold(bestAway.away_price, bestHome.home_price), crossed: hold(bestAway.away_price, bestHome.home_price) < 0, books,
            }],
        }],
    };
}

/**
 * An all-conference table with made-up players at real schools: one conference whose coaches and AP each pick a team, one that names a single
 * team and has no 2024, a returner listed at two spots, and a school (Troy) the national honors lack. test/allConference.test.ts counts over it.
 */
export function allConferenceFixture() {
    const SEC = [[0, 'Alan Sample', 'QB', 'A1C1', 9_000_001], [1, 'Ben Sample Jr.', 'RB', 'A2C1'], [1, 'Ben Sample Jr.', 'AP', 'C1'], [0, 'Carl Sample', 'T', 'A1C2'], [1, 'Dan Sample', 'LB', 'C3'], [0, 'Ed Sample', 'K', 'A2']];
    const SUN_BELT = [[2, 'Fred Sample', 'QB', '1', 9_000_002], [2, 'Gus Sample', 'DE', '2'], [3, 'Hal Sample', 'CB', '1'], [3, 'Ian Sample', 'P', '3']];
    return {
        license: 'CC BY-SA 4.0', source: 'Fixture', dump: '2026-12', gaps: 'Missing is the Sun Belt in 2024.',
        conferences: [['sec', 'SEC'], ['sun-belt', 'Sun Belt']],
        schools: [['Alabama', 333, true], ['Georgia', 61, true], ['Troy', 2653, true], ['App State', 2026, true]],
        teams: [
            ['sun-belt', 2023, '2023 Sun Belt Conference football season', SUN_BELT], ['sec', 2024, '2024 All-SEC football team', SEC.slice(0, 4)],
            ['sec', 2025, '2025 All-SEC football team', SEC], ['sun-belt', 2025, '2025 Sun Belt Conference football season', SUN_BELT.slice(0, 3)],
        ],
    };
}

/**
 * { kv: [{ key, value, metadata? }] for SESSION, r2: [{ key, body }] for PRO_BUCKET } at `now` (epoch ms). `season` is
 * the one /predictions opens on, utils/constants.ts CURRENT_YEAR (the seed script applies its rule, utils/season.ts).
 */
export function localStoreFixtures(season, now = Date.now()) {
    const preds = [prediction(now, season, 1, { settled: true }), prediction(now, season, 2, { settled: true }), prediction(now, season, 3, { settled: false })];
    return {
        kv: [
            ...preds.map((r) => ({ key: `pred:v1:cfb:${season}:${r.gameId}`, value: JSON.stringify(r), metadata: r })),
            { key: `pro:ent:${FIXTURE_EMAIL}`, value: JSON.stringify({ tier: 'pro', expires: new Date(now + 30 * DAY).toISOString() }) },
        ],
        r2: [
            { key: 'pro/odds/odds.json', body: JSON.stringify(oddsBoard(now)) },
            { key: 'honors/cfb-all-conference.json', body: JSON.stringify(allConferenceFixture()) },
        ],
    };
}
