import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
    formatPlayerMetric, gameStatLine, isEspnAthleteId, isGsisId, isPlayerPath,
    GAME_PERCENTILE_MIN_PLAYS, gamePercentileGroup, seasonGamePercentileGroup, percentileFromBreaks, percentileOf, playerHref, playerPath, rollUpSeasons, SPLIT_PARTITIONS,
    formatHeight, PLAYER_STAT_MINIMUMS, playerBoardSort, totalGameLog, unrankedSeasons, watchLeader, type SeasonRow,
} from '../src/utils/players';
import { SDV_PLAYER_METRIC_CATEGORIES } from '../src/utils/constants';
import { cleanField, cleanTextForTeam, isMemeTeam, joinWithAnd, numberOrNull } from '../src/utils/misc';

// The arithmetic the player pages do over the Data API's player-keyed reads,
// against the REAL bodies those routes return (captured 2026-09-19 from the
// ingested rows; see fixtures/README.md). The reconciliation assertions are the
// point: `/games` and `/splits` aggregate the same pbp population, so the game
// log has to sum to the `all` split exactly, and each pair of split groups has
// to partition it. If a producer change breaks that, it breaks here and not on
// a live page.
const cfb = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());
const nfl = JSON.parse(readFileSync(new URL('./fixtures/player-nfl-16800-2024.json', import.meta.url)).toString());
const CASES = [['cfb', cfb], ['nfl', nfl]] as const;

describe('the gated path shape', () => {
    test('matches both leagues segment-exact', () => {
        for (const p of ['/players/4433971', '/nfl/players/16800', '/nfl/players/00-0031381']) {
            expect(isPlayerPath(p), p).toBe(true);
        }
        // the bare index is the leaderboard redirect, not a player page
        for (const p of ['/', '/nfl', '/players', '/players/', '/nfl/players', '/nfl/players/', '/playersx', '/year/2025/players/passing', '/nfl/year/2024/players/passing', '/team/183', '/game/401634304']) {
            expect(isPlayerPath(p), p).toBe(false);
        }
    });

    test('playerPath prefixes the league and carries the season', () => {
        expect(playerPath('cfb', 4433971)).toBe('/players/4433971');
        expect(playerPath('nfl', '16800', 2024)).toBe('/nfl/players/16800?season=2024');
        expect(playerPath('cfb', '4433971', null)).toBe('/players/4433971');
    });

    test('id shapes: ESPN athlete ids are digits, gsis ids are the nflverse form', () => {
        expect(isEspnAthleteId('4433971')).toBe(true);
        expect(isEspnAthleteId('16800')).toBe(true);
        for (const bad of ['00-0031381', '4433971.0', 'kyle', '', '-1', '1e5']) expect(isEspnAthleteId(bad), bad).toBe(false);
        expect(isGsisId('00-0031381')).toBe(true);
        for (const bad of ['16800', '00-003138', '0-0031381', 'AdamDa01']) expect(isGsisId(bad), bad).toBe(false);
    });
});

describe.each(CASES)('%s reconciliation', (_league, fx) => {
    const games = fx.games.data;
    const splits: any[] = fx.splits.data;
    const all = splits.find((s) => s.split === 'all');

    test('the season summary is the game log summed, and equals the all-plays split', () => {
        const totals = totalGameLog(games);
        expect(totals.games).toBe(games.length);
        expect(totals.plays).toBe(all.plays);
        expect(totals.successes).toBe(all.successes);
        expect(totals.epa).toBeCloseTo(all.epa, 6);
        // the rates are recomputed from the counts, never carried
        expect(totals.epa_per_play).toBeCloseTo(all.epa / all.plays, 10);
        expect(totals.success_rate).toBeCloseTo(all.successes / all.plays, 10);
    });

    test('every split group partitions the all-plays population', () => {
        for (const group of SPLIT_PARTITIONS) {
            const rows = group.map((k) => splits.find((s) => s.split === k));
            expect(rows.every(Boolean), group.join('+')).toBe(true);
            expect(rows.reduce((t, r) => t + r.plays, 0), group.join('+')).toBe(all.plays);
            expect(rows.reduce((t, r) => t + r.successes, 0), group.join('+')).toBe(all.successes);
        }
    });

    test("every split's published rates recompute from the counts beside them", () => {
        for (const s of splits) {
            if (!s.plays) { expect(s.epa_per_play).toBeNull(); continue; }
            expect(s.epa_per_play, s.split).toBeCloseTo(s.epa / s.plays, 10);
            expect(s.success_rate, s.split).toBeCloseTo(s.successes / s.plays, 10);
        }
    });

    test('per-role plays sum to the game total on every game-log row', () => {
        for (const g of games) {
            expect(g.passer_plays + g.rusher_plays + g.receiver_plays, String(g.game_id)).toBe(g.plays);
        }
    });
});

describe('career roll-up', () => {
    const rows = (fx: any, category: string): SeasonRow[] => fx.seasons.data.filter((r: SeasonRow) => r.category === category);

    test('additive columns sum and the rates recompute from the sums', () => {
        const passing = rows(cfb, 'passing');
        expect(passing.length).toBe(4); // 2021-2024
        const career = rollUpSeasons(passing)!;
        expect(career).not.toBeNull();
        for (const k of ['plays', 'dropbacks', 'TEPA', 'yards', 'comp', 'att', 'games']) {
            expect(career[k], k).toBeCloseTo(passing.reduce((t, r) => t + Number(r[k] ?? 0), 0), 6);
        }
        // a passer's EPA/play is per DROPBACK -- the leaderboards label it EPA/DB
        // and the API documents the quirk; dividing by plays would publish a
        // different number under the same header
        expect(career.EPAplay as number).toBeCloseTo(Number(career.TEPA) / Number(career.dropbacks), 10);
        expect(career.EPAplay as number).not.toBeCloseTo(Number(career.TEPA) / Number(career.plays), 4);
        // Cmp% counts interceptions as attempts, as every season row does: 534 + 326 + 20 + 37, not `att`'s 900
        expect(career.comppct as number).toBeCloseTo(613 / 917, 10);
        // the published attempts win over the ones read back from the rate
        const withColumn = passing.map((r) => ({ ...r, comppct_n: 1000 }));
        expect(rollUpSeasons(withColumn)!.comppct as number).toBeCloseTo(613 / 4000, 10);
        expect(career.yardsdropback as number).toBeCloseTo(Number(career.sack_adj_yards) / Number(career.dropbacks), 10);
    });

    test('success rate is play-weighted, not an average of averages', () => {
        const recv = rows(nfl, 'receiving');
        const career = rollUpSeasons(recv)!;
        const weighted = recv.reduce((t, r) => t + Number(r.success) * Number(r.plays), 0) / recv.reduce((t, r) => t + Number(r.plays), 0);
        expect(career.success as number).toBeCloseTo(weighted, 12);
        const naive = recv.reduce((t, r) => t + Number(r.success), 0) / recv.length;
        expect(career.success as number).not.toBeCloseTo(naive, 6);
        // receiving EPA/play is per play, and catch % is catches over targets
        expect(career.EPAplay as number).toBeCloseTo(Number(career.TEPA) / Number(career.plays), 10);
        expect(career.catchpct as number).toBeCloseTo(Number(career.comp) / Number(career.targets), 10);
    });

    test('a single row has nothing to roll up', () => {
        expect(rollUpSeasons(rows(nfl, 'passing'))).toBeNull(); // one 2022 dropback
        expect(rollUpSeasons([])).toBeNull();
    });
});

describe('formatting', () => {
    test('a metric renders exactly as the season leaderboards render it', () => {
        const row = cfb.seasons.data.find((r: any) => r.category === 'passing' && r.season === 2024);
        expect(formatPlayerMetric('passing', 'EPAplay', row.EPAplay)).toBe('0.31');
        expect(formatPlayerMetric('passing', 'dropbacks', row.dropbacks)).toBe('558');
        // yards are whole counts, as carries and dropbacks are (was "4191.0")
        expect(formatPlayerMetric('passing', 'sack_adj_yards', row.sack_adj_yards)).toBe('4191');
        expect(formatPlayerMetric('rushing', 'yards', 1174)).toBe('1174');
        expect(formatPlayerMetric('receiving', 'yards', 1640)).toBe('1640');
        // a percent column carries its sign, scaled by the leaderboards' multiplier
        expect(formatPlayerMetric('passing', 'success', row.success)).toBe('54.2%');
        expect(formatPlayerMetric('passing', 'EPAplay', null)).toBe('—');
        expect(formatPlayerMetric('receiving', 'catchpct', 0.6666666)).toBe('66.7%');
    });

    test('the percentile is the producer\'s _pct, clamped, or null', () => {
        const row = cfb.seasons.data.find((r: any) => r.category === 'passing' && r.season === 2024);
        expect(percentileOf(row, 'EPAplay')).toBeCloseTo(94.6969696969697, 10);
        expect(percentileOf(row, 'games')).toBeNull();
        expect(percentileOf({ x_pct: 140 }, 'x')).toBe(100);
        expect(percentileOf({ x_pct: -3 }, 'x')).toBe(0);
    });

    test('within his position, the percentile is the producer\'s _pos_pct, else _pct', () => {
        // Justice Haynes 2025: 93.7 among every rusher (QBs included), 99.5 among RBs
        const row = { EPAplay_pct: 93.7, EPAplay_pos_pct: 99.5, yards_pct: 80 };
        expect(percentileOf(row, 'EPAplay', true)).toBe(99.5);
        expect(percentileOf(row, 'EPAplay')).toBe(93.7);
        // no position percentile published: the all-qualifier one
        expect(percentileOf(row, 'yards', true)).toBe(80);
        expect(percentileOf({ x_pos_pct: 120 }, 'x', true)).toBe(100);
        expect(percentileOf({}, 'x', true)).toBeNull();
    });

    test('a value tied across breakpoints reads the middle of its tie run, not the top', () => {
        // success rate is lumpy: 20% of player-games at exactly 0, 14% at exactly 1.0
        const sr = Array.from({ length: 101 }, (_, i) => (i <= 19 ? 0 : i >= 87 ? 1 : (i - 19) / 68));
        expect(percentileFromBreaks(sr, 0)).toBe(10);     // was 19
        expect(percentileFromBreaks(sr, 1)).toBe(94);     // was 100
        // an untied value keeps the largest breakpoint at or below it
        expect(percentileFromBreaks(sr, (50.5 - 19) / 68)).toBe(50);
        expect(percentileFromBreaks(sr, -1)).toBe(0);
        expect(percentileFromBreaks([0, 1, 2], 5)).toBe(2);
        expect(percentileFromBreaks(sr, null)).toBeNull();
        expect(percentileFromBreaks(undefined, 0.5)).toBeNull();
    });

    test("the cohort is the SEASON's roster group, else the identity's position", () => {
        const rows = [{ category: 'rushing', season: 2023, position_group: 'QB' }, { category: 'receiving', season: 2024, position_group: 'WR' }] as any[];
        expect(seasonGamePercentileGroup(rows, 2023, 'Wide Receiver')).toBe('QB');   // converted: his 2023 was a QB's
        expect(seasonGamePercentileGroup(rows, 2024, 'QB')).toBe('WR');
        expect(seasonGamePercentileGroup(rows, 2022, 'Wide Receiver')).toBe('WR');   // no row: the fallback
        expect(seasonGamePercentileGroup([{ category: 'rushing', season: 2022, position_group: 'OL' }] as any[], 2022, 'QB')).toBeNull();   // a group with no cohort is not widened to his current one
    });

    test('a roster position maps to the game-percentile cohort, both spellings', () => {
        // NFL and pre-2025 CFB rosters abbreviate; CFB 2025+ spells the position out
        expect(gamePercentileGroup('QB')).toBe('QB');
        expect(gamePercentileGroup('Quarterback')).toBe('QB');
        expect(gamePercentileGroup('FB')).toBe('RB');
        expect(gamePercentileGroup('Running Back')).toBe('RB');
        expect(gamePercentileGroup('Wide Receiver')).toBe('WR');
        expect(gamePercentileGroup('Tight End')).toBe('TE');
        // no cohort: the all-player ladder
        expect(gamePercentileGroup('Linebacker')).toBeNull();
        expect(gamePercentileGroup('K')).toBeNull();
        expect(gamePercentileGroup(null)).toBeNull();
        expect(GAME_PERCENTILE_MIN_PLAYS).toBe(5);
    });

    test('the stat line reads the league its box came from', () => {
        const cfbGame = cfb.games.data[0];
        expect(gameStatLine(cfbGame, 'cfb')).toBe('27/39, 354 yds, 4 TD, 1 INT; 5 car, -1 yds, 0 TD');
        // the NFL box is nflverse weekly stats: different keys, numeric values
        const nflGame = nfl.games.data[0];
        expect(gameStatLine(nflGame, 'nfl')).toBe('5/6 tgt, 59 yds, 0 TD');
        expect(gameStatLine(undefined, 'cfb')).toBe('');
        expect(gameStatLine({}, 'cfb')).toBe('');
        // ESPN's box is STRINGS, so `"0"` and `"0/0"` are truthy: counting on
        // truthiness printed a phantom line for an empty category
        expect(gameStatLine({ box: { 'completions/passingAttempts': '0/0', rushingAttempts: '0', receptions: '0' } }, 'cfb')).toBe('');
        expect(gameStatLine({ box: { rushingAttempts: '3', rushingYards: '12', rushingTouchdowns: '0' } }, 'cfb'))
            .toBe('3 car, 12 yds, 0 TD');
        // reading a CFB box as an NFL one must produce nothing, not a wrong line
        expect(gameStatLine({ box: cfbGame.box }, 'nfl')).toBe('');
    });

    test('a CFB rushing line is the plays, not ESPN\'s sack-adjusted box', () => {
        // ESPN's college box books a sack as a carry for negative yards; the row's
        // play-derived columns do not, and they win wherever the API serves them
        const box = { rushingAttempts: '5', rushingYards: '-1', rushingTouchdowns: '0' };
        expect(gameStatLine({ box, rusher_carries: 4, rusher_yards: 8, rusher_tds: 0 }, 'cfb'))
            .toBe('4 car, 8 yds, 0 TD');
        // every "carry" the box listed was a sack: no rushing phrase at all
        expect(gameStatLine({ box, rusher_carries: 0, rusher_yards: 0, rusher_tds: 0 }, 'cfb')).toBe('');
        // a row from before the API served them falls back to the box
        expect(gameStatLine({ box }, 'cfb')).toBe('5 car, -1 yds, 0 TD');
        // the NFL box is already sack-free (nflverse counts the NFL's way), so it wins
        expect(gameStatLine({ box: { carries: 14, rushing_yards: 30, rushing_tds: 2 }, rusher_carries: 11 }, 'nfl'))
            .toBe('14 car, 30 yds, 2 TD');
    });

    test('numberOrNull keeps 0 and rejects the API\'s empty markers', () => {
        expect(numberOrNull(0)).toBe(0);
        for (const v of [null, undefined, '', 'NA', 'x', NaN]) expect(numberOrNull(v), String(v)).toBeNull();
    });
});

describe('one href decides every player link', () => {
    // The leaderboards, the usage box and the advanced box score all name a
    // player; every one of them asks this, so the flag and the id shape are
    // checked once rather than per call site.
    test('the flag and the id shape are both part of the decision', () => {
        expect(playerHref('4433971', { league: 'cfb'})).toBe('/players/4433971');
        expect(playerHref('4433971', { league: 'cfb' }, 2023)).toBe('/players/4433971?season=2023');
        // no preview cookie
        expect(playerHref(null, { league: 'cfb' })).toBeNull();
        expect(playerHref('4433971.0', { league: 'cfb' })).toBeNull();
        // the NFL leaderboards key on gsis; the route 301s it to the ESPN id
        expect(playerHref('00-0031381', { league: 'nfl' })).toBe('/nfl/players/00-0031381');
        expect(playerHref('00-0031381', { league: 'cfb' })).toBeNull();
    });
});

describe('the shared readers the player pages centralised', () => {
    test('numberOrNull takes the WHOLE string or nothing', () => {
        // CodeRabbit on #267: `parseFloat` reads a numeric prefix, so a malformed
        // producer value used to render and aggregate as a real statistic.
        expect(numberOrNull('12abc')).toBeNull();
        expect(numberOrNull('4433971.0px')).toBeNull();
        expect(numberOrNull('1,234')).toBeNull();
        expect(numberOrNull(' 12.5 ')).toBe(12.5);
        expect(numberOrNull('-0.31')).toBe(-0.31);
        expect(numberOrNull('NA')).toBeNull();
        expect(numberOrNull('')).toBeNull();
        expect(numberOrNull(null)).toBeNull();
        expect(numberOrNull(NaN)).toBeNull();
        expect(numberOrNull(Infinity)).toBeNull();
        expect(numberOrNull({})).toBeNull();
        expect(numberOrNull(true)).toBeNull();
        expect(numberOrNull(0)).toBe(0);
    });

    test('the meme list is read off the team a name BELONGS to, not the row it rides on', () => {
        // A game-log row carries the player's own team id, so `cleanField` on it
        // lowercased every opponent once his team made the list (review on #267).
        expect(cleanTextForTeam('Georgia', 61)).toBe('georgia');
        expect(cleanTextForTeam('Marshall', 276)).toBe('Marshall');
        expect(cleanTextForTeam('Kyle McCord', 61)).toBe('kyle mccord');
        expect(cleanTextForTeam(null, 61)).toBe('');
        expect(cleanTextForTeam('Georgia', null)).toBe('Georgia');
        expect(isMemeTeam(61)).toBe(true);
        expect(isMemeTeam('61')).toBe(true);
        expect(isMemeTeam(null)).toBe(false);
        expect(isMemeTeam('')).toBe(false);
        // cleanField keeps its own behaviour: ANY id on the row being listed counts
        expect(cleanField({ team_id: 61, name: 'Georgia' }, 'name')).toBe('georgia');
        expect(cleanField({ team_id: 183, name: 'Syracuse' }, 'name')).toBe('Syracuse');
        expect(cleanField(null, 'name')).toBe('');
    });

    test('a season with no published rank is the payload saying "did not qualify"', () => {
        const row = { category: 'rushing', season: 2026, plays: 6, TEPA_rank: null, yards_rank: null };
        expect(unrankedSeasons([row])).toEqual([2026]);
        expect(unrankedSeasons([{ ...row, TEPA_rank: 31 }])).toEqual([]);
        expect(unrankedSeasons([])).toEqual([]);
        // per season, ascending; a traded season qualifies if either team row ranked
        const career = [row, { ...row, season: 2025, TEPA_rank: 12 }, { ...row, season: 2024 },
            { ...row, season: 2023 }, { ...row, season: 2023, team_id: 2, TEPA_rank: 40 }];
        expect(unrankedSeasons(career)).toEqual([2024, 2026]);
        expect(joinWithAnd([2024])).toBe('2024');
        expect(joinWithAnd([2024, 2026])).toBe('2024 and 2026');
        expect(joinWithAnd([2023, 2024, 2026])).toBe('2023, 2024, and 2026');
        // every category the leaderboards rank has a minimum to quote
        for (const c of ['passing', 'rushing', 'receiving']) expect(PLAYER_STAT_MINIMUMS[c]).toMatch(/^min\. /);
    });
});

describe('the bio line', () => {
    test('both leagues publish a height in inches; the site writes one as feet-inches', () => {
        expect(formatHeight(75)).toBe('6-3');
        expect(formatHeight(75.0)).toBe('6-3');
        expect(formatHeight(72)).toBe('6-0');
        expect(formatHeight('73')).toBe('6-1');
        expect(formatHeight(null)).toBeNull();
        expect(formatHeight(0)).toBeNull();
        expect(formatHeight('tall')).toBeNull();
    });
});

describe('the player board sorts from the dropdown config (one list, so they cannot drift)', () => {
    test('every metric in the dropdown: a counting one by value, every other by its _rank', () => {
        for (const [category, metrics] of Object.entries(SDV_PLAYER_METRIC_CATEGORIES)) {
            for (const [metric, m] of Object.entries(metrics)) {
                expect(playerBoardSort(category, metric), `${category}.${metric}`).toEqual(
                    m.counting ? { sortBy: metric, ranked: false } : { sortBy: `${metric}_rank`, ranked: true });
            }
        }
    });
    test('the four counting stats the board always sorted by value still do, and only they', () => {
        const counting = Object.entries(SDV_PLAYER_METRIC_CATEGORIES)
            .flatMap(([c, ms]) => Object.entries(ms).filter(([, m]) => m.counting).map(([k]) => `${c}.${k}`));
        expect(counting.sort()).toEqual(['passing.dropbacks', 'receiving.comp', 'receiving.targets', 'rushing.plays']);
        expect(playerBoardSort('passing', 'dropbacks')).toEqual({ sortBy: 'dropbacks', ranked: false });
        expect(playerBoardSort('rushing', 'plays')).toEqual({ sortBy: 'plays', ranked: false });
        expect(playerBoardSort('receiving', 'comp')).toEqual({ sortBy: 'comp', ranked: false });
        expect(playerBoardSort('receiving', 'targets')).toEqual({ sortBy: 'targets', ranked: false });
        expect(playerBoardSort('passing', 'EPAplay')).toEqual({ sortBy: 'EPAplay_rank', ranked: true });
    });
    test('a metric the config does not know sorts by rank, as before', () => {
        expect(playerBoardSort('passing', 'nonsense')).toEqual({ sortBy: 'nonsense_rank', ranked: true });
    });
});

describe('players to watch', () => {
    // Kent State 2026 through week 9 (gameonpaper.com/year/2026/team/2309, captured 2026-10-30): the
    // preview for 401866451 named Da'Realyst Clark (1 dropback, +2.07 EPA) over the starter, and a
    // 7-carry back (+1.71) over the backs with the carries. position_group and qualification (a
    // TEPA_rank) are the Data API's for the same players, read 2026-11-25.
    const passing = [
        { passer_player_name: 'Dru DeShields', position_group: 'QB', TEPA: -0.62, TEPA_rank: 116, dropbacks: 201 },
        { passer_player_name: 'Nolan Good', position_group: 'QB', TEPA: -9.9, TEPA_rank: null, dropbacks: 7 },
        { passer_player_name: 'Ethan Thanthanavong', position_group: 'QB', TEPA: -0.76, TEPA_rank: null, dropbacks: 2 },
        { passer_player_name: "Da'Realyst Clark", position_group: 'WR', TEPA: 2.07, TEPA_rank: null, dropbacks: 1 },
    ];
    const rushing = [
        { rusher_player_name: 'Brandon White', position_group: 'RB', TEPA: -6.91, TEPA_rank: 272, plays: 57 },
        { rusher_player_name: 'Dru DeShields', position_group: 'QB', TEPA: -3.87, TEPA_rank: null, plays: 44 },
        { rusher_player_name: 'Hunter Hopperton', position_group: 'RB', TEPA: 1.71, TEPA_rank: null, plays: 7 },
    ];

    test('the passer is the quarterback with the most dropbacks, not the best total EPA', () => {
        expect(watchLeader(passing, 'passing')?.passer_player_name).toBe('Dru DeShields');
        // a dropbacks tie goes to total EPA -- among quarterbacks: Clark is a receiver
        const tied = passing.map((r) => ({ ...r, dropbacks: 10, TEPA_rank: null }));
        expect(watchLeader(tied, 'passing')?.passer_player_name).toBe('Dru DeShields');
    });

    test('the rusher is the most valuable qualifier, not a 7-carry back', () => {
        expect(watchLeader(rushing, 'rushing')?.rusher_player_name).toBe('Brandon White');
        expect(watchLeader([], 'receiving')).toBeNull();
    });

    // Green Bay at the Rams, 2026 week 12 (401873079): both teams' rows as the card reads them,
    // from the Data API on 2026-11-25 (fixtures/README.md). The preview named Tucker Kraft -- a
    // tight end with 4 carries and +1.56 EPA -- Green Bay's rusher.
    const rows = JSON.parse(readFileSync(new URL('./fixtures/players-to-watch-nfl-2026.json', import.meta.url), 'utf8'));
    const leader = (team: string, category: 'passing' | 'rushing' | 'receiving') => {
        const r = watchLeader(rows[team][category], category) as Record<string, unknown> | null;
        return r?.[`${{ passing: 'passer', rushing: 'rusher', receiving: 'receiver' }[category]}_player_name`];
    };

    test('a tight end is never the rusher to watch', () => {
        expect(rows['9'].rushing.find((r: any) => r.rusher_player_name === 'T.Kraft').position_group).toBe('TE');
        expect(leader('9', 'rushing')).not.toBe('T.Kraft');
    });

    test('with no qualified rusher yet, it is the back with the most carries', () => {
        // nobody in Green Bay's backfield has 6.25 carries per team-game (Lloyd: 61 in 10)
        expect(rows['9'].rushing.some((r: any) => r.TEPA_rank != null)).toBe(false);
        expect(leader('9', 'rushing')).toBe('M.Lloyd');
    });

    test('the Rams: the most valuable qualifier at each position', () => {
        expect(leader('14', 'passing')).toBe('M.Stafford');
        expect(leader('14', 'rushing')).toBe('B.Corum');
        expect(leader('9', 'passing')).toBe('J.Love');
        // a tight end can still be the receiver to watch; here the qualified leader is a wideout
        expect(leader('9', 'receiving')).toBe('C.Watson');
    });
});
