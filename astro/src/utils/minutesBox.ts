/**
 * A final's player box for the minutes the reader picks (ACC-2026-0227, 'bball-minutes-box'), counted from the play-by-play
 * and the stints. The server packs the game into minutes; the page's script adds up the ones asked for. The count was
 * checked against ESPN's box on 21 seasons of finals between 2006-07 and 2026-27. In NBA seasons since 2020-21 and WNBA
 * seasons since 2019, at most 1 player line in 100 is off in any one count (test/minutesBox.test.ts has five games).
 */
import type { NbaGame, NbaPlay, NbaPlayerRow } from '../resources/nbaGame';
import type { ShiftReads } from '../resources/gameStints';
import type { Court } from '../basketball/config';
import { threeBreakY } from '../nba/data/court';
import { clockSeconds } from '../basketball/shotFilters';
import { orderPlayers } from '../nba/data/game';
import { MINUTES_STATS, type Counts, type MinutesPack, type MinutesStat, type MinuteSlot } from './minutesLines';

const OVERTIME = 300;
/** A game whose counts are off the official box by more than this in all (both teams, every count) is not shown. */
export const MOST_OFF = 10;
/** The NBA stopped charging players with missed end-of-period heaves in 2025-26 (they are team attempts). */
const TEAM_HEAVES_FROM = 2026;

const isTurnover = (type: string) => /turnover|traveling/i.test(type) && !/^no turnover$/i.test(type);
/** A foul that counts against the player: not a technical, nor the turnover an offensive foul is also entered as. The type's name varies by season. */
const isPersonal = (p: NbaPlay) => /foul|charge|block|take/i.test(`${p.typeText} ${p.text}`) && !/turnover|technical|tech ?foul|3.second/i.test(`${p.typeText} ${p.text}`);

/** The official box's counts for a player (it has no fouls). */
function officialCounts(row: NbaPlayerRow): Omit<Counts, 'pts' | 'pf'> {
    const [[fgm, fga], [fg3m, fg3a], [ftm, fta]] = [row.fg, row.fg3, row.ft].map((s) => [0, 1].map((k) => Number(s.split('-')[k]) || 0));
    return { reb: row.rebounds ?? 0, ast: row.assists ?? 0, stl: row.steals ?? 0, blk: row.blocks ?? 0, tov: row.turnovers ?? 0, fgm, fga, fg3m, fg3a, ftm, fta };
}

/** A missed three ESPN's text does not call one is read from its place on the court. */
export function isThree(p: NbaPlay, court: Court): boolean {
    if (p.scoringPlay) return p.scoreValue === 3;
    if (/three point/i.test(p.text)) return true;
    if (/two point/i.test(p.text) || p.xLegacy == null || p.yLegacy == null) return false;
    return (Math.abs(p.xLegacy) >= court.threeCornerX && p.yLegacy <= threeBreakY(court)) || Math.hypot(p.xLegacy, p.yLegacy) >= court.threeRadius;
}

/** What one play adds, by ESPN athlete id. */
export function playCounts(p: NbaPlay, court: Court, teamHeaves: boolean): [id: number, stat: MinutesStat, n: number][] {
    const type = p.typeText ?? '', a = p.athleteId, b = p.athleteId2, out: [number, MinutesStat, number][] = [];
    const add = (id: number | null, stat: MinutesStat, n = 1) => { if (id != null) out.push([id, stat, n]); };
    if (/^free throw/i.test(type)) {
        add(a, 'fta');
        // older plays carry no value on a free throw
        if (p.scoringPlay) { add(a, 'ftm'); add(a, 'pts'); }
    } else if (p.shootingPlay) {
        if (!(teamHeaves && !p.scoringPlay && /heave/i.test(type))) {
            const three = isThree(p, court);
            add(a, 'fga');
            if (three) add(a, 'fg3a');
            if (p.scoringPlay) { add(a, 'fgm'); if (three) add(a, 'fg3m'); }
        }
        if (p.scoringPlay) { add(a, 'pts', p.scoreValue); add(b, 'ast'); }
        else if (/block/i.test(p.text)) add(b, 'blk');
    } else if (/^(offensive|defensive) rebound$/i.test(type)) add(a, 'reb');
    else if (isTurnover(type)) {
        add(a, 'tov');
        if (/steal/i.test(p.text)) add(b, 'stl');
    } else if (isPersonal(p)) {
        add(a, 'pf');
        if (/^double/i.test(type)) add(b, 'pf');
    }
    return out;
}

/** The game's minutes, where each period starts (seconds since the tip), and the minute a play counts in (null: no clock that fits its period). */
export function gameMinutes(game: Pick<NbaGame, 'regulation' | 'periods'>, periodMinutes: number) {
    const length = (period: number) => (period <= game.regulation ? periodMinutes * 60 : OVERTIME);
    const minutes: MinuteSlot[] = [], first: number[] = [], tip: number[] = [];
    let seconds = 0;
    for (let period = 1; period <= game.periods; period++) {
        first[period] = minutes.length;
        tip[period] = seconds;
        for (let left = length(period); left > 0; left -= 60) minutes.push({ period, from: left, to: left - 60 });
        seconds += length(period);
    }
    const minuteOf = (p: Pick<NbaPlay, 'period' | 'clock'>): number | null => {
        const clock = clockSeconds(p.clock);
        if (clock == null || first[p.period] == null || clock > length(p.period)) return null;
        return first[p.period] + Math.min(Math.floor((length(p.period) - clock) / 60), length(p.period) / 60 - 1);
    };
    return { minutes, tip, length, minuteOf };
}

/**
 * Null when the plays cannot be counted: a play with no clock, a player whose points do not come to the official box, or
 * other counts too far from it (MOST_OFF).
 */
export function packMinutes(game: NbaGame, reads: ShiftReads, court: Court, periodMinutes: number, league: string): MinutesPack | null {
    if (!reads.stints.length || !game.plays.length) return null;
    const { minutes, tip, length, minuteOf } = gameMinutes(game, periodMinutes);
    const rows = (['away', 'home'] as const).flatMap((side) => {
        const { starters, bench, dnp } = orderPlayers(game[side].players);
        return [...starters, ...bench, ...dnp].map((row) => ({ row, side }));
    });
    const at = new Map(rows.map(({ row }, i) => [row.athlete_id, i]));
    const teamHeaves = league === 'nba' && (game.season ?? 0) >= TEAM_HEAVES_FROM;
    const total = new Map<string, number>();
    for (const p of game.plays) {
        // older seasons name the player who stole the ball first; the text always opens with the one who lost it
        const second = p.athleteId2 == null ? undefined : at.get(p.athleteId2);
        const stolen = second != null && isTurnover(p.typeText ?? '') && p.text.startsWith(rows[second].row.name);
        const counts = playCounts(stolen ? { ...p, athleteId: p.athleteId2, athleteId2: p.athleteId } : p, court, teamHeaves);
        if (!counts.length) continue;
        const minute = minuteOf(p);
        if (minute == null) return null;
        for (const [id, stat, n] of counts) {
            const player = at.get(id);
            if (player == null) continue;
            const key = `${minute},${player},${MINUTES_STATS.indexOf(stat)}`;
            total.set(key, (total.get(key) ?? 0) + n);
        }
    }
    const counts = [...total].map(([key, n]) => [...key.split(',').map(Number), n] as MinutesPack['counts'][number]);
    const summed = rows.map(() => MINUTES_STATS.map(() => 0));
    for (const [, player, stat, n] of counts) summed[player][stat] += n;
    if (rows.some(({ row }, i) => (row.points ?? 0) !== summed[i][0])) return null;
    const off = rows.reduce((t, { row }, i) => t + Object.entries(officialCounts(row)).reduce((u, [stat, n]) => u + Math.abs(n - summed[i][MINUTES_STATS.indexOf(stat as MinutesStat)]), 0), 0);
    if (off > MOST_OFF) return null;
    return {
        minutes, counts,
        players: rows.map(({ row, side }) => ({ id: String(row.athlete_id), side, name: row.name, short: row.short_name ?? row.name, position: row.position })),
        floor: rows.map(({ row, side }) => {
            const mine = reads.stints.filter((s) => s.espn === String(row.athlete_id) && s.side === side);
            if (!mine.length) return null;
            return mine.map((s) => [tip[s.period] + length(s.period) - Number(s.clock_in), tip[s.period] + length(s.period) - Number(s.clock_out)] as [number, number]);
        }),
    };
}
