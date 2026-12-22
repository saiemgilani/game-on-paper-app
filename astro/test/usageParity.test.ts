import { expect, test } from 'vitest';
import seasons from './fixtures/nfl-season-usage.json';
import { compareUsage, checkUsage } from '../scripts/lib/usage-parity.mjs';

const table = (data: unknown[]) => ({ data, count: data.length, next: null });
const clean = seasons[2025];
const stale = seasons[2026];

// ESPN schedule projections captured from nfl/espn_schedule on 2026-12-22.
const final = { season: 2026, game_id: 401872657, season_type_id: 2, completed: true, home_id: 14, away_id: 25 };
const missing = { season: 2026, game_id: 401873139, season_type_id: 2, completed: true, home_id: 12, away_id: 17 };
const upcoming = { season: 2026, game_id: 401873175, season_type_id: 2, completed: false, home_id: 28, away_id: 6 };

test('NFL usage counts postseason and separates multiple missing IDs on one team', () => {
    expect(compareUsage(2025, table(clean.adv_player_usage), table(clean.usage_players)))
        .toMatchObject({ status: 'pass', expected: 3, excludedGames: 0 });
});

test('the 2026 release has both a preseason-only player and a mixed season', async () => {
    const queries: string[] = [];
    const gaps: string[] = [];
    const result = await checkUsage('https://example.org/', 2026, async (url: string) => {
        queries.push(url);
        if (url.includes('/espn_schedule?')) return { status: 200, body: table([final, missing]) };
        return { status: 200, body: table(url.includes('/adv_player_usage?') ? stale.adv_player_usage : stale.usage_players) };
    }, (game: string) => gaps.push(game));
    expect(gaps).toEqual([String(missing.game_id)]);
    expect(JSON.stringify(result)).not.toContain(String(missing.game_id));
    expect(result).toMatchObject({ status: 'fail', extra: 1, missing: 0, changed: 1, excludedGames: 4 });
    expect(result).toMatchObject({ missingGames: 1, completedGames: 2, parity: 'fail' });
    expect(queries).toHaveLength(3);
    expect(queries.find(url => url.includes('/usage_players?'))).toContain('team_touches');
    expect(queries.every(url => url.includes('season=2026') && url.endsWith('limit=10000'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Taylor');
    expect(compareUsage(2026, table(stale.adv_player_usage), table(stale.corrected))).toMatchObject({ status: 'pass', expected: 2 });
});

test('refuse truncated, inconsistent and duplicate tables and stale shares', () => {
    const games = table(clean.adv_player_usage);
    const season = table(clean.usage_players);
    const [game] = games.data;
    const [row, ...others] = clean.usage_players;
    for (const bad of [table([]), { ...games, next: 'page2' }, { ...games, count: 1 },
        table([...games.data, game]), table([{ ...clean.adv_player_usage[0], season_type: null }, ...games.data.slice(1)])]) {
        expect(compareUsage(2025, bad, season).status).toBe('fail');
    }
    for (const bad of [table(others), { ...season, next: 'page2' }, table([row, ...season.data]),
        table([{ ...row, touch_share: row.touch_share + 0.01 }, ...others])]) {
        expect(compareUsage(2025, games, bad).status).toBe('fail');
    }
});

test('season denominator must match even with zero touches, and teammates must agree on game totals', () => {
    const [turner, ...other] = clean.adv_player_usage;
    const corrupt = { ...turner, team_touches: 1041 };
    const board = table(clean.usage_players);
    expect(compareUsage(2025, table([corrupt, ...other]), board)).toMatchObject({ status: 'fail', changed: 1 });
    const badBoard = clean.usage_players.map(row => row.player_id === turner.player_id ? { ...row, team_touches: null } : row);
    expect(compareUsage(2025, table(clean.adv_player_usage), table(badBoard)).status).toBe('fail');
    // Teammate credit from the same 2025 postseason Data API game.
    const teammate = { ...turner, player_id: '16002', player_name: 'Kyle Juszczyk', touches: 4, opportunities: 4 };
    expect(compareUsage(2025, table([corrupt, teammate, ...other]), board)).toMatchObject({
        status: 'fail', reason: 'inconsistent game team touches',
    });
});

test('matching rows cannot hide missing games, missing sides or an unreadable schedule', async () => {
    const check = (schedule: unknown, players = stale.corrected, credits = stale.adv_player_usage) =>
        checkUsage('https://example.org/', 2026, async (url: string) => {
            if (url.includes('/espn_schedule?')) return { status: schedule ? 200 : 503, body: schedule };
            return { status: 200, body: table(url.includes('/adv_player_usage?') ? credits : players) };
        });
    expect(await check(table([final, upcoming]))).toMatchObject({
        status: 'pass', completedGames: 1, missingGames: 0, partialGames: 0, unexpectedGames: 0,
    });
    expect(await check(table([final, missing]))).toMatchObject({ status: 'fail', parity: 'pass', missingGames: 1 });
    expect(await check(table([final]), stale.corrected.slice(1), stale.adv_player_usage.slice(1)))
        .toMatchObject({ status: 'fail', parity: 'pass', partialGames: 1 });
    expect(await check(table([missing]))).toMatchObject({ status: 'fail', unexpectedGames: 1 });
    for (const invalid of [null, table([]), table([upcoming]), table([final, final]), { ...table([final]), next: 'more' }]) {
        expect(await check(invalid)).toMatchObject({ status: 'fail', parity: 'pass' });
    }
});
