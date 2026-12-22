import { expect, test } from 'vitest';
import seasons from './fixtures/nfl-season-usage.json';
import { compareUsage, checkUsage } from '../scripts/lib/usage-parity.mjs';

const table = (data: unknown[]) => ({ data, count: data.length, next: null });
const clean = seasons[2025];
const stale = seasons[2026];

test('NFL usage counts postseason and separates multiple missing IDs on one team', () => {
    expect(compareUsage(2025, table(clean.adv_player_usage), table(clean.usage_players)))
        .toMatchObject({ status: 'pass', expected: 3, excludedGames: 0 });
});

test('the 2026 release has both a preseason-only player and a mixed season', async () => {
    const queries: string[] = [];
    const result = await checkUsage('https://example.org/', 2026, async (url: string) => {
        queries.push(url);
        return { status: 200, body: table(url.includes('/adv_player_usage?') ? stale.adv_player_usage : stale.usage_players) };
    });
    expect(result).toMatchObject({ status: 'fail', extra: 1, missing: 0, changed: 1, excludedGames: 4 });
    expect(queries).toHaveLength(2);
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
