import { expect, test } from 'vitest';
import christmas from './fixtures/nfl-scoreboard-20261225.json';
import saints from './fixtures/nfl-usage-401772889.json';
import seasons from './fixtures/nfl-season-usage.json';
import { compareUsage, checkUsage, monitorUsage, rawGameState } from '../scripts/lib/usage-parity.mjs';

const table = (data: unknown[]) => ({ data, count: data.length, next: null });
const clean = seasons[2025];
const stale = seasons[2026];

// ESPN schedule projections captured from nfl/espn_schedule on 2026-12-22.
const final = { season: 2026, game_id: 401872657, season_type_id: 2, completed: true, home_id: 14, away_id: 25 };
const missing = { season: 2026, game_id: 401873139, season_type_id: 2, completed: true, home_id: 12, away_id: 17 };
const upcoming = { season: 2026, game_id: 401873175, season_type_id: 2, completed: false, home_id: 28, away_id: 6 };

test('report unassigned touches locally and reject over-credit even if the board agrees', () => {
    // Complete New Orleans side from adv_player_usage, captured 2026-12-26.
    // The team denominator includes one touch without a player credit.
    const compare = (rows: typeof saints, differences: object[]) => compareUsage(2025, table(rows),
        table(rows.map(r => ({ ...r, games: 1, touch_share: r.touches / r.team_touches }))),
        side => differences.push(side));
    const sides: object[] = [];
    const result = compare(saints, sides);
    expect(result).toMatchObject({ status: 'pass', unattributedTouches: 1, overcreditedSides: 0 });
    expect(sides).toEqual([{ game: '401772889', team: '18', teamTouches: 59, creditedTouches: 58 }]);
    expect(JSON.stringify(result)).not.toContain('401772889');
    expect(compare(saints.map(r => ({ ...r, team_touches: 57 })), []))
        .toMatchObject({ status: 'fail', overcreditedSides: 1, changed: 0 });
});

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

// Projections of the scheduled and final records for Chiefs-Patriots from
// nfl-raw (final at f450cba7d2d4ec619ecf65875124eceb8b53400f).
test('raw status reads plays nested under completed drives', () => {
    const game = '401873139';
    const gap = { season: 2026, game, type: 2, home: '12', away: '17' };
    const competition = {
        id: game, status: { type: { completed: true, state: 'post', name: 'STATUS_FINAL' } },
        competitors: [{ homeAway: 'home', team: { id: '12' }, score: '20' }, { homeAway: 'away', team: { id: '17' }, score: '23' }],
    };
    const header = { id: game, season: { year: 2026, type: 2 }, competitions: [competition] };
    // First and last drive projections at 7bc3e4fab.
    const kickoff = { id: '40187313941', period: { number: 1 }, homeScore: 0, awayScore: 0, type: { text: 'Kickoff' } };
    const end = { id: '4018731394535', period: { number: 4 }, homeScore: 20, awayScore: 23, type: { text: 'End of Game' } };
    const drives = { previous: [{ plays: [kickoff] }, { plays: [end] }] };
    expect(rawGameState(gap, { header, drives })).toBe('final with plays');
    for (const drive of drives.previous) {
        expect(rawGameState(gap, { header, drives: { previous: [drive] } })).toBe('unverified play span');
    }
    for (const side of ['homeScore', 'awayScore'] as const) {
        const stale = { previous: [{ plays: [kickoff, { ...end, [side]: kickoff[side] }] }] };
        expect(rawGameState(gap, { header, drives: stale })).toBe('unverified play score');
    }
    expect(rawGameState(gap, { header })).toBe('no plays');
    expect(rawGameState({ ...gap, game: '401772980' }, { header, drives })).toBe('wrong game');
    expect(rawGameState({ ...gap, home: '17', away: '12' }, { header, drives })).toBe('team mismatch');
    expect(rawGameState({ ...gap, type: 1 }, { header, drives })).toBe('season mismatch');
    expect(rawGameState(gap, { header: { ...header, id: [game] }, drives })).toBe('wrong game');
    competition.status.type.name = 'STATUS_CANCELED';
    expect(rawGameState(gap, { header, drives })).toBe('unverified final');
    competition.status.type.name = 'STATUS_SCHEDULED';
    competition.status.type.state = 'pre';
    expect(rawGameState(gap, { header, drives })).toBe('unverified final');
    competition.status.type.completed = false;
    expect(rawGameState(gap, { header })).toBe('not final');
});

test('an unavailable season board still diagnoses missing finals', async () => {
    const gaps: string[] = [];
    const result = await checkUsage('https://example.org/', 2026, async (url: string) => {
        if (url.includes('/espn_schedule?')) return { status: 200, body: table([final, missing]) };
        if (url.includes('/usage_players?')) return { status: 503, body: null };
        return { status: 200, body: table(stale.adv_player_usage) };
    }, (game: string) => gaps.push(game));
    expect(gaps).toEqual([String(missing.game_id)]);
    expect(result).toMatchObject({ status: 'fail', parity: 'fail', missingGames: 1 });
    expect(result.reason).toContain('503');
});

test('operator monitor retries a changing snapshot and fails closed on persistent churn', async () => {
    const earlier = '2026-12-22T02:31:11Z', later = '2026-12-22T15:33:16Z';
    const check = (stamps: string[]) => monitorUsage('https://example.org/', 2026, async (url: string) => {
        if (url.endsWith('meta')) return { status: 200, body: { datasets: {
            'nfl.usage_players': earlier, 'nfl.adv_player_usage': earlier, 'nfl.espn_schedule': stamps.shift(),
        } } };
        if (url.includes('/espn_schedule?')) return { status: 200, body: table([final]) };
        return { status: 200, body: table(url.includes('/adv_player_usage?') ? stale.adv_player_usage : stale.corrected) };
    });
    expect(await check([earlier, later, later, later])).toMatchObject({ result: { status: 'pass' } });
    expect(await check([earlier, later, earlier, later])).toMatchObject({ result: { status: 'fail', reason: 'ingest changed during comparison' } });
    expect(await check([])).toMatchObject({ result: { status: 'fail', metadata: 'unavailable' } });
});

test('a stable operator sample distinguishes missing sides without exposing game IDs on the card', async () => {
    const stamp = '2026-12-22T15:33:16Z';
    const check = (metadata: boolean) => monitorUsage('https://example.org/', 2026, async (url: string) => {
        if (url.endsWith('meta')) return { status: metadata ? 200 : 503, body: { datasets: {
            'nfl.usage_players': stamp, 'nfl.adv_player_usage': stamp, 'nfl.espn_schedule': stamp,
        } } };
        if (url.includes('/espn_schedule?')) return { status: 200, body: table([final, missing]) };
        const rows = url.includes('/adv_player_usage?') ? stale.adv_player_usage : stale.corrected;
        return { status: 200, body: table(rows.slice(1)) };
    });
    const { result, gaps } = await check(true);
    expect(result).toMatchObject({ status: 'fail', partialGames: 1, missingGames: 1 });
    expect(JSON.stringify(result)).not.toContain(String(missing.game_id));
    expect(gaps).toEqual([
        { season: 2026, game: String(final.game_id), type: 2, home: '14', away: '25', missingSides: ['home'] },
        { season: 2026, game: String(missing.game_id), type: 2, home: '12', away: '17', missingSides: ['home', 'away'] },
    ]);
    expect(await check(false)).toMatchObject({ result: { status: 'fail', metadata: 'unavailable' }, gaps: [] });
});

test('complete empty credits expose all finals, incomplete pages expose none', async () => {
    for (const credits of [table([]), { ...table([]), next: 'cursor' }]) {
        const gaps: string[] = [];
        const result = await checkUsage('https://example.org/', 2026, async (url: string) => {
            if (url.includes('/espn_schedule?')) return { status: 200, body: table([final, missing, upcoming]) };
            return { status: 200, body: url.includes('/adv_player_usage?') ? credits : table(stale.corrected) };
        }, (game: string) => gaps.push(game));
        expect(result.status).toBe('fail');
        expect(gaps).toEqual(credits.next ? [] : [String(final.game_id), String(missing.game_id)]);
    }
});

test('ordinary evidence stops after a failed board without spending a schedule read', async () => {
    const queries: string[] = [];
    const result = await checkUsage('https://example.org/', 2026, async (url: string) => {
        queries.push(url);
        if (url.includes('/adv_player_usage?')) return { status: 200, body: table(stale.adv_player_usage) };
        return { status: 503, body: null };
    });
    expect(result).toMatchObject({ status: 'fail', reason: 'NFL usage HTTP 503' });
    expect(queries).toHaveLength(2);
});

// Projected ESPN NFL scoreboard and SDV schedule captured Dec 26 at 05:30 UTC.
// Rams at Seattle kicked off on Dec 25 ET but Dec 26 UTC.
const holiday = [
    { game_id: 401873141, home_id: 3, away_id: 9, completed: true },
    { game_id: 401873142, home_id: 7, away_id: 2, completed: true },
    { game_id: 401873143, home_id: 26, away_id: 14, completed: false },
].map(row => ({ season: 2026, season_type_id: 2, ...row }));

function auditDay(schedule = holiday, events = christmas.events, stable = true) {
    const stamp = '2026-12-26T02:32:23Z';
    return monitorUsage('https://example.org/', 2026, async (url: string) => {
        if (url.endsWith('/meta')) return { status: 200, body: { datasets: {
            'nfl.usage_players': stamp, 'nfl.adv_player_usage': stamp, 'nfl.espn_schedule': stable ? stamp : null,
        } } };
        if (url.includes('/espn_schedule?')) return { status: 200, body: table([final, ...schedule]) };
        return { status: 200, body: table(url.includes('/adv_player_usage?') ? stale.adv_player_usage : stale.corrected) };
    }, { day: '20261225', events });
}

test('the public final missing from schedule completion is separate from the two missing credit pairs', async () => {
    const { review, result, gaps } = await auditDay();
    expect(review).toEqual({ day: '20261225', status: 'fail', finals: 3, conflicts: [{ game: '401873143', schedule: 'not final' }] });
    expect(result).toMatchObject({ completedGames: 3, missingGames: 2 });
    expect(gaps.map(({ game }: { game: string }) => game)).toEqual(['401873141', '401873142']);
    expect(JSON.stringify(result)).not.toContain('401873143');
    const caughtUp = await auditDay(holiday.map(row => ({ ...row, completed: true })));
    expect(caughtUp.review).toMatchObject({ status: 'pass', finals: 3 });
    expect(caughtUp.result).toMatchObject({ status: 'fail', missingGames: 3 });
    expect((await auditDay(holiday.slice(0, 2))).review).toMatchObject({ conflicts: [{ game: '401873143', schedule: 'missing' }] });
    const reversed = holiday.map(row => row.completed ? row : { ...row, home_id: row.away_id, away_id: row.home_id });
    expect((await auditDay(reversed)).review).toMatchObject({ conflicts: [{ game: '401873143', schedule: 'identity mismatch' }] });
    expect((await auditDay(holiday, christmas.events, false)).review).toBeUndefined();
});

test('malformed or ambiguous scoreboards cannot certify the schedule', async () => {
    const [first] = christmas.events;
    for (const events of [[], [...christmas.events, first], [{ ...first, date: '2026-12-26T23:00Z' }],
        [{ ...first, competitions: [...first.competitions, ...first.competitions] }]]) {
        expect((await auditDay(holiday, events)).review).toEqual({ day: '20261225', status: 'unverified' });
    }
});

test('raw diagnostics use the ESPN identity for schedule gaps only on a complete stable day', async () => {
    const seattle = { game: '401873143', season: 2026, type: 2, home: '26', away: '14' };
    expect((await auditDay()).scheduleGaps).toEqual([{ ...seattle, schedule: 'not final' }]);
    expect((await auditDay(holiday.slice(0, 2))).scheduleGaps).toEqual([{ ...seattle, schedule: 'missing' }]);
    expect((await auditDay(holiday.map(r => ({ ...r, completed: true })))).scheduleGaps).toEqual([]);
    const reversed = holiday.map(r => ({ ...r, home_id: r.away_id, away_id: r.home_id }));
    expect((await auditDay(reversed)).scheduleGaps).toEqual([]);
    // A late duplicate must discard even a previously valid candidate.
    expect((await auditDay(holiday, [...christmas.events, christmas.events[0]])).scheduleGaps).toEqual([]);
    expect((await auditDay(holiday, christmas.events, false)).scheduleGaps).toBeUndefined();
});
