import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import {
    decodePlan, encodePlan, factorMatchups, gameBox, gameEdges, gameLines, MINUTES_SLOPE, parseSheet, planChange, planPlayers, planTotal, resultLine, rotationLines,
    scoutNotes, shareMinutes, TEAM_MINUTES, without, type PlanPlayer,
} from '../src/utils/staffReport';

// The staff workspace's arithmetic (utils/staffReport.ts) on Duke's and North Carolina's real 2025-26 rows; see fixtures/README.md.
const rows: Record<string, Record<string, any>[]> = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/staff-workspace-mbb-2026.json.gz', import.meta.url))).toString());
const DUKE = 150, UNC = 153, UCONN_GAME = 401856577;
const season = (team: number) => rows.team_season_rates.find((r) => Number(r.team_id) === team && r.split === 'all') as any;
const duke = season(DUKE), unc = season(UNC);

describe('the matchup', () => {
    test('one offense against the other defense, each cell the producer\'s own number and rank', () => {
        const [efg, tov, orb, ft] = factorMatchups(unc, duke);
        expect([efg.key, efg.offense.value, efg.defense.value]).toEqual(['efg', unc.efg_pct, duke.opp_efg_pct]);
        expect([efg.offense.rank, efg.defense.rank]).toEqual([72, 16]);
        expect(tov.gap).toBeCloseTo(unc.tov_pct_pct - duke.opp_tov_pct_pct, 10);
        expect([tov.gap! > 0, orb.gap! < 0, ft.gap! < 0]).toEqual([true, true, true]);
    });

    test('the keys go to the side the gap favors, widest first', () => {
        const { us, them } = gameEdges({ name: 'UNC', rates: unc }, { name: 'DUKE', rates: duke });
        expect(us.map((e) => e.text)).toEqual(['Turnovers: UNC turns it over on 14.0% of its possessions (25th), and DUKE forces turnovers on 17.2% (146th).']);
        expect(them.map((e) => e.text.split(':')[0])).toEqual(['Turnovers', 'Offensive rebounds', 'Free throw attempts per shot']);
        expect(them.map((e) => e.gap)).toEqual([...them.map((e) => e.gap)].sort((a, b) => b - a));
        // the other bench reads the same keys the other way round
        const flipped = gameEdges({ name: 'DUKE', rates: duke }, { name: 'UNC', rates: unc });
        expect([flipped.us.map((e) => e.text), flipped.them.map((e) => e.text)]).toEqual([them.map((e) => e.text), us.map((e) => e.text)]);
    });

    test('a missing number makes no key', () => {
        expect(gameEdges({ name: 'UNC', rates: { ...unc, tov_pct: null } }, { name: 'DUKE', rates: duke }).us).toEqual([]);
    });
});

describe('what stands out', () => {
    test('Duke\'s eight most unusual traits, the most unusual first', () => {
        const notes = scoutNotes(duke, rows.team_shot_zones.find((r) => Number(r.team_id) === DUKE) as any);
        expect(notes).toHaveLength(8);
        expect(notes[0]).toBe('Defends without fouling: opponents take 0.23 free throws a shot (2nd).');
        expect(notes).toContain('Crashes the offensive glass: rebounds 38.4% of its misses (7th).');
    });

    test('nothing to read, nothing said', () => expect(scoutNotes(null, null)).toEqual([]));
});

describe('sharing minutes', () => {
    test('whole minutes that add up, none past the cap', () => {
        for (const weights of [[33.5, 28.3, 23.5, 22.8, 24.9, 20.2, 19.7, 21.9, 9.6], [100, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1]]) {
            const out = shareMinutes(weights, 200);
            expect(out.reduce((a, b) => a + b, 0)).toBe(200);
            expect(out.every((m) => Number.isInteger(m) && m >= 0 && m <= 40)).toBe(true);
        }
    });

    test('too few players for the game leaves the rest over', () => {
        expect(shareMinutes([1, 1, 1], 200)).toEqual([40, 40, 40]);
        expect(shareMinutes([0, 0], 200)).toEqual([0, 0]);
    });
});

/** Duke's real rotation: ESPN's box rows and the producer's box BPM. */
const rotation = () => {
    const games = [...new Set(rows.player_box.filter((r) => Number(r.team_id) === DUKE).map((r) => String(r.game_id)))];
    const values = rows.player_value;
    const players = values.map((v) => {
        const mine = rows.player_box.filter((r) => String(r.athlete_id) === String(v.player_id));
        const minutes = games.map((g) => { const r = mine.find((m) => String(m.game_id) === g); return r && Number(r.minutes) > 0 ? Number(r.minutes) : null; });
        const played = minutes.filter((m) => m !== null) as number[];
        return { id: String(v.player_id), name: v.player, gp: played.length, gs: 0, mpg: played.reduce((a, b) => a + b, 0) / Math.max(1, played.length), minutes };
    });
    return { lines: rotationLines({ games: games.map((id) => ({ id })), players } as any, values as any), games: games.length };
};

describe('the rotation builder', () => {
    const { lines, games } = rotation();
    const players = planPlayers(lines, games);
    const usual = decodePlan(players, null);
    const boozer = players.find((p) => p.name === 'Cameron Boozer')!;

    test('usual and recent minutes both fill a game, and the usual plan changes nothing', () => {
        expect(games).toBe(38);
        expect([planTotal(players, usual), players.reduce((t, p) => t + p.recent, 0)]).toEqual([TEAM_MINUTES, TEAM_MINUTES]);
        expect(planChange(players, usual, 0.67)).toBe(0);
        expect(boozer.usual).toBe(34);
    });

    test('taking a player out hands the same minutes on, and the change is their box BPM at the measured rate', () => {
        const next = without(players, usual, boozer.id);
        expect([next[boozer.id], planTotal(players, next)]).toEqual([0, TEAM_MINUTES]);
        expect(Object.values(next).every((m) => m <= 40)).toBe(true);
        const byHand = players.reduce((t, p) => t + p.bpm! * (next[p.id] - p.usual), 0) / 40 * 0.67 * MINUTES_SLOPE;
        expect(planChange(players, next, 0.67)).toBeCloseTo(byHand, 10);
        expect(byHand).toBeLessThan(-1);
    });

    test('a plan survives its address, and an address cannot break one', () => {
        const next = without(players, usual, boozer.id);
        expect(decodePlan(players, encodePlan(players, next))).toEqual(next);
        expect(encodePlan(players, usual)).toBe('');
        for (const raw of ['', 'x', '999.10', `${boozer.id}.41`, `${boozer.id}.-1`, 'constructor.5', `${boozer.id}.1.2`]) expect(decodePlan(players, raw), raw).toEqual(usual);
    });

    test('nobody left to take the minutes: they stay to give out', () => {
        const five: PlanPlayer[] = players.slice(0, 5).map((p) => ({ ...p, usual: 40 }));
        const plan = without(five, decodePlan(five, null), five[0].id);
        expect(planTotal(five, plan)).toBe(160);
    });
});

describe('after a game', () => {
    const listed = rows.schedule.find((g) => Number(g.id) === UCONN_GAME)!;
    const mine = rows.game_team_rates.find((r) => Number(r.game_id) === UCONN_GAME && Number(r.team_id) === DUKE) as any;
    const theirs = rows.game_team_rates.find((r) => Number(r.game_id) === UCONN_GAME && Number(r.team_id) !== DUKE) as any;
    const all = rows.game_team_rates.filter((r) => Number(r.team_id) === DUKE).map((rates) => ({ rates })) as any;

    test('each number against the season, and its place among the team\'s own games', () => {
        const { offense, defense } = gameLines(mine, theirs, duke, all);
        const ranked = all.filter((g: any) => g.rates.off_rtg > mine.off_rtg).length + 1;
        expect(offense[0]).toEqual({ label: 'Points per 100 possessions', value: '114.7', season: '122.3', place: ranked, of: 38, better: false });
        expect(offense.find((l) => l.label === 'Turnovers')).toMatchObject({ value: '18.2%', better: false });
        // more points allowed and fewer turnovers forced are both worse
        expect(defense.map((l) => l.better)).toEqual([false, false, false, false, false]);
        expect(gameLines(mine, null, duke, all).defense).toHaveLength(1);
    });

    test('the result against the projection', () => {
        const home = Number(listed.home_id) === DUKE;
        const game = { teamScore: Number(home ? listed.home_score : listed.away_score), oppScore: Number(home ? listed.away_score : listed.home_score) };
        expect(resultLine(game, 'Duke', 'UConn', 6)).toBe('Duke lost to UConn 73-72. The pregame projection had Duke by 6.0, so Duke finished 7.0 points worse.');
        expect(resultLine(game, 'Duke', 'UConn', null)).toBe('Duke lost to UConn 73-72.');
        expect(resultLine(game, 'Duke', 'UConn', -1)).toBe('Duke lost to UConn 73-72. The pregame projection had UConn by 1.0, so Duke finished on it.');
        expect(resultLine({ teamScore: null, oppScore: 1 }, 'Duke', 'UConn', 1)).toBeNull();
    });

    test('the box is the team\'s players who got in, starters first, and adds up to the score', () => {
        const box = gameBox(rows.player_box.filter((r) => Number(r.game_id) === UCONN_GAME) as any, DUKE);
        expect(box.slice(0, 5).every((p) => p.started)).toBe(true);
        expect(box.slice(5).some((p) => p.started)).toBe(false);
        expect(box.reduce((t, p) => t + Number(p.points), 0)).toBe(72);
    });
});

test('an unknown sheet is the scouting report', () => expect([parseSheet('rotation'), parseSheet('x'), parseSheet(null)]).toEqual(['rotation', 'scout', 'scout']));
