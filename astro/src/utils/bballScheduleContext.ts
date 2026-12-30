/**
 * BB-G53's pure steps ('bball-schedule-context'): each schedule game's rest, back-to-back, third-in-four-nights and
 * road-trip position, its opponent's strength, the team's closing line and ATS result, and the rotation (minutes by player
 * by game). Rest follows sdv-py's nba_rest_travel (BB-D23): days off since the team's previous game (0 on a back-to-back),
 * capped at REST_CAP, a season opener capped; a third in four nights is a game whose second-previous game was at most three
 * days earlier. Days are the tip's day where the league keeps its scoreboard. A road trip is a run of games away from home
 * (a neutral site counts as away). The ATS result and the line are the producer's (game_lines); this only turns home/away
 * into the team's side. The projection is the producer's (rated_priors: the pros' rated prior, college's exp_home_margin), turned to the team's side; the
 * result against it (W: won by more than projected, or lost by less) is the producer's turned the same way, and is
 * counted here for a final the producer has not graded yet; its W-L is counted here (Q21 on GOP#457).
 */
import { DateTime } from 'luxon';
import type { AtsResult, LineRow, OppStrength, ProjRow, RotationBoxRow, ScheduleContextReads } from '../resources/bballScheduleContext';
import type { ScheduleRow } from './teamSeason';
import { numberOrNull } from './misc';

/** sdv-py nba_rest_travel.REST_CAP: two or more days off is "rested". */
export const REST_CAP = 2;

export type Ats = 'W' | 'L' | 'P';
export interface GameContext {
    /** days off before the game, 0..REST_CAP */
    rest: number;
    b2b: boolean;
    threeInFour: boolean;
    /** the game's place in a road trip; null at home */
    trip: { game: number; of: number } | null;
    /** null: no strength row for the opponent (or the read failed) */
    opp: OppStrength | null;
    /** the team's closing spread (negative: favoured); null with no line */
    spread: number | null;
    /** null until the game is final, or with no line */
    ats: Ats | null;
    /** the team's projected margin (positive: projected to win by); null with no projection */
    proj: number | null;
    /** the final margin against the projection; null until the game is final, or with no projection */
    vsProj: Ats | null;
}

const isTrue = (v: unknown) => v === true || v === 'true' || v === 'TRUE';
/** the tip's calendar day in `zone`, as a day number (so a daylight-saving switch is no fraction of a day) */
const localDay = (iso: string, zone: string) => {
    const t = DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone);
    return Date.UTC(t.year, t.month - 1, t.day) / 86_400_000;
};

/** The team's side of a producer's home / away / push result. */
const teamSide = (r: AtsResult | null | undefined, listedHome: boolean): Ats | null =>
    r === 'push' ? 'P' : r === 'home' || r === 'away' ? ((r === 'home') === listedHome ? 'W' : 'L') : null;

/** The team's side of the producer's ATS result: `listedHome` is ESPN's home team, which a neutral site keeps. */
export function teamAts(line: LineRow | undefined, listedHome: boolean): { spread: number | null; ats: Ats | null } {
    const close = numberOrNull(line?.spread_home_close);
    const spread = close === null ? null : listedHome ? close : -close;
    return { spread: spread === 0 ? 0 : spread, ats: teamSide(line?.ats_result, listedHome) };
}

function hasFinalScore(g: Pick<ScheduleRow, 'completed' | 'teamScore' | 'oppScore'>): g is { completed: true; teamScore: number; oppScore: number } {
    return g.completed === true && g.teamScore !== null && Number.isSafeInteger(g.teamScore) && g.teamScore >= 0
        && g.oppScore !== null && Number.isSafeInteger(g.oppScore) && g.oppScore >= 0
        && g.teamScore !== g.oppScore;
}

/** The team's side of the producer's projected home margin, and (final games) the result against it: the producer's `result` where it has one, else counted from the score. */
export function teamProj(p: Pick<ProjRow, 'margin' | 'result'> | undefined, listedHome: boolean, g: Pick<ScheduleRow, 'completed' | 'teamScore' | 'oppScore'>): { proj: number | null; vsProj: Ats | null } {
    if (p === undefined || !Number.isFinite(p.margin)) return { proj: null, vsProj: null };
    const proj = listedHome ? p.margin : -p.margin;
    if (!hasFinalScore(g)) return { proj, vsProj: null };
    const d = g.teamScore - g.oppScore - proj;
    return { proj, vsProj: teamSide(p.result, listedHome) ?? (d > 0 ? 'W' : d < 0 ? 'L' : 'P') };
}

/** The producer's projection, only when its home side is ESPN's (as the game page's card checks). */
const sameSides = (p: ProjRow | undefined, listedHome: boolean): ProjRow | undefined => (p?.teamHome === listedHome ? p : undefined);

/** Every schedule game's context by game id. `rows` in date order (scheduleRows); `listedHome` by game id. */
export function scheduleContext(rows: ScheduleRow[], listedHome: Map<string, boolean>, reads: ScheduleContextReads, zone: string): Map<string, GameContext> {
    const out = new Map<string, GameContext>();
    const days = rows.map((g) => localDay(g.date, zone));
    // road trips: each maximal run of non-home games, numbered within the run
    const tripOf: ({ game: number; of: number } | null)[] = rows.map(() => null);
    for (let i = 0; i < rows.length; ) {
        if (rows[i].venue === 'home') { i++; continue; }
        let j = i;
        while (j < rows.length && rows[j].venue !== 'home') j++;
        for (let k = i; k < j; k++) tripOf[k] = { game: k - i + 1, of: j - i };
        i = j;
    }
    rows.forEach((g, i) => {
        const gap = i > 0 ? days[i] - days[i - 1] - 1 : REST_CAP;
        const rest = Math.min(Math.max(gap, 0), REST_CAP);
        const threeInFour = i > 1 && days[i] - days[i - 2] <= 3;
        // A neutral location says nothing about which side the producer lists first.
        const home = listedHome.get(g.gameId) ?? (g.venue === 'neutral' ? undefined : g.venue === 'home');
        const line = home === undefined ? { spread: null, ats: null } : teamAts(reads.lines?.get(g.gameId), home);
        out.set(g.gameId, {
            rest,
            b2b: rest === 0,
            threeInFour,
            trip: tripOf[i],
            opp: reads.strength?.get(String(g.oppId)) ?? null,
            spread: line.spread,
            ats: hasFinalScore(g) ? line.ats : null,
            ...(home === undefined ? { proj: null, vsProj: null } : teamProj(sameSides(reads.proj?.get(g.gameId), home), home, g)),
        });
    });
    return out;
}

/** W-L-P against the closing line (`ats`) or the projection (`vsProj`) over the final games with one. */
export function atsRecord(ctx: Iterable<GameContext>, key: 'ats' | 'vsProj' = 'ats'): { w: number; l: number; p: number } {
    const rec = { w: 0, l: 0, p: 0 };
    for (const c of ctx) { const r = c[key]; if (r) rec[r === 'W' ? 'w' : r === 'L' ? 'l' : 'p']++; }
    return rec;
}

/** W-L on the second night of a back-to-back, over the final games. */
export function b2bRecord(rows: ScheduleRow[], ctx: Map<string, GameContext>): { games: number; w: number; l: number } {
    const rec = { games: 0, w: 0, l: 0 };
    for (const g of rows) {
        if (!ctx.get(g.gameId)?.b2b) continue;
        rec.games++;
        if (g.teamScore !== null && g.oppScore !== null) rec[g.teamScore > g.oppScore ? 'w' : 'l']++;
    }
    return rec;
}

interface RotationPlayer {
    id: string;
    name: string;
    gp: number;
    gs: number;
    /** minutes per game played */
    mpg: number;
    /** one per rotation game: minutes, or null when he did not play */
    minutes: (number | null)[];
    started: boolean[];
}
export interface Rotation {
    /** the final games with box rows, in date order: the strip's columns */
    games: ScheduleRow[];
    /** every player with a minute, most minutes first (the depth order) */
    players: RotationPlayer[];
    /** the most-used starting five and its starts; null with no five-man start */
    five: { names: string[]; starts: number } | null;
    /** distinct starting fives */
    fives: number;
}

// Replayed box rows count once. Omit a disputed player-game from both minutes and starting fives.
function rotationRows(box: RotationBoxRow[]) {
    const rows = new Map<string, RotationBoxRow | null>();
    for (const row of box) {
        const key = String(row.game_id) + ':' + row.athlete_id;
        const prior = rows.get(key);
        if (prior === undefined) rows.set(key, row);
        else if (prior && (numberOrNull(prior.minutes) !== numberOrNull(row.minutes)
            || isTrue(prior.starter) !== isTrue(row.starter)
            || isTrue(prior.did_not_play) !== isTrue(row.did_not_play))) rows.set(key, null);
    }
    return [...rows.values()].filter((row): row is RotationBoxRow => row !== null);
}

export function rotation(rows: ScheduleRow[], box: RotationBoxRow[]): Rotation {
    const byGame = new Map<string, RotationBoxRow[]>();
    for (const r of rotationRows(box)) {
        const k = String(r.game_id);
        byGame.set(k, [...(byGame.get(k) ?? []), r]);
    }
    const games = rows.filter((g) => g.completed && byGame.has(g.gameId));
    const players = new Map<string, RotationPlayer>();
    const fiveCount = new Map<string, number>();
    games.forEach((g, i) => {
        const starters: string[] = [];
        for (const r of byGame.get(g.gameId)!) {
            const id = String(r.athlete_id);
            const min = isTrue(r.did_not_play) ? null : numberOrNull(r.minutes);
            const played = min !== null && min > 0;
            const started = played && isTrue(r.starter);
            if (!played) continue;
            let p = players.get(id);
            if (!p) {
                p = { id, name: String(r.athlete_short_name ?? id), gp: 0, gs: 0, mpg: 0, minutes: games.map(() => null), started: games.map(() => false) };
                players.set(id, p);
            }
            p.gp++;
            p.mpg += min;
            p.minutes[i] = min;
            if (started) { p.gs++; p.started[i] = true; starters.push(id); }
        }
        if (starters.length === 5) {
            const key = starters.sort().join(',');
            fiveCount.set(key, (fiveCount.get(key) ?? 0) + 1);
        }
    });
    const list = [...players.values()].map((p) => ({ ...p, total: p.mpg, mpg: p.mpg / p.gp }));
    list.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    let five: Rotation['five'] = null;
    for (const [key, starts] of fiveCount) {
        if (!five || starts > five.starts) five = { names: key.split(','), starts };
    }
    if (five) {
        const order = new Map(list.map((p, i) => [p.id, i]));
        five.names = five.names.sort((a, b) => order.get(a)! - order.get(b)!).map((id) => players.get(id)!.name);
    }
    return { games, players: list.map(({ total: _t, ...p }) => p), five, fives: fiveCount.size };
}

/** ACC-2026-0067: a five with fewer straight starts than this is an interruption (injury churn), not a change. */
export const FIVE_MIN_RUN = 3;
/** A side of the split with fewer games than this is too small to compare. */
export const SPLIT_MIN_GAMES = 5;

export interface SplitSide {
    games: number;
    w: number;
    l: number;
    from: ScheduleRow;
    to: ScheduleRow;
    /** possession-weighted per 100 (sum(rtg * poss) / sum(poss)); null with no rated game */
    off: number | null;
    def: number | null;
    net: number | null;
    /** weighted by game minutes */
    pace: number | null;
    /** the games with possessions and both ratings, the ratings' sample */
    rated: number;
}
interface FiveRun {
    from: ScheduleRow;
    to: ScheduleRow;
    /** games this five started between `from` and `to` */
    starts: number;
    names: string[];
    /** against the previous run's five (or the game before, for the first) */
    in: string[];
    out: string[];
}
export interface FiveSplit {
    /** final games with five box starters, the split's games (the rotation strip's games with a five-man start) */
    counted: number;
    /** each five with 3+ straight starts, oldest first; a shorter run between two of the same five's is no change */
    runs: FiveRun[];
    /** the latest of `runs`; null when no five started 3 straight games */
    current: FiveRun | null;
    /** the latest counted game's five is `current` (false: a short run has followed it) */
    latest: boolean;
    /** the games before `current.from`; null when there are none (the five has not changed) */
    before: SplitSide | null;
    /** `current.from` onward */
    after: SplitSide | null;
}

function splitSide(games: ScheduleRow[]): SplitSide {
    let w = 0, l = 0, poss = 0, offSum = 0, defSum = 0, minutes = 0, paceSum = 0, rated = 0;
    for (const g of games) {
        if (g.teamScore !== null && g.oppScore !== null) { if (g.teamScore > g.oppScore) w++; else l++; }
        const p = numberOrNull(g.rates?.possessions), o = numberOrNull(g.rates?.off_rtg), d = numberOrNull(g.rates?.def_rtg);
        if (p !== null && p > 0 && o !== null && d !== null) { poss += p; offSum += o * p; defSum += d * p; rated++; }
        const m = numberOrNull(g.rates?.game_minutes), pace = numberOrNull(g.rates?.pace);
        if (m !== null && m > 0 && pace !== null) { minutes += m; paceSum += pace * m; }
    }
    // sum and divide once: never an average of game ratings (sdv-db's team_game_possessions rule)
    const off = poss > 0 ? offSum / poss : null, def = poss > 0 ? defSum / poss : null;
    return { games: games.length, w, l, from: games[0], to: games[games.length - 1], off, def, net: off !== null && def !== null ? off - def : null, pace: minutes > 0 ? paceSum / minutes : null, rated };
}

/**
 * The starting-five split: the team's games before and after its latest starting-five change, from the box starters
 * (`rows` in date order, scheduleRows). A game's five is its five starters who played (the rotation strip's rule; a game
 * without five is skipped and counts on neither side). `depth` orders names (the strip's player ids, most minutes first).
 */
export function startingFiveSplit(rows: ScheduleRow[], box: RotationBoxRow[], depth: readonly string[] = []): FiveSplit {
    const starters = new Map<string, string[]>();
    const names = new Map<string, string>();
    for (const r of rotationRows(box)) {
        const min = isTrue(r.did_not_play) ? null : numberOrNull(r.minutes);
        if (min === null || min <= 0 || !isTrue(r.starter)) continue;
        const id = String(r.athlete_id);
        names.set(id, String(r.athlete_short_name ?? id));
        const k = String(r.game_id);
        starters.set(k, [...(starters.get(k) ?? []), id]);
    }
    const games = rows.filter((g) => g.completed && starters.get(g.gameId)?.length === 5);
    const keys = games.map((g) => [...starters.get(g.gameId)!].sort().join(','));
    const raw: { key: string; s: number; e: number }[] = [];
    keys.forEach((key, i) => { const last = raw.at(-1); if (last?.key === key) last.e = i; else raw.push({ key, s: i, e: i }); });
    const merged: { key: string; s: number; e: number }[] = [];
    for (const r of raw) {
        if (r.e - r.s + 1 < FIVE_MIN_RUN) continue;
        const last = merged.at(-1);
        if (last?.key === r.key) last.e = r.e; else merged.push({ ...r });
    }
    const order = new Map(depth.map((id, i) => [id, i]));
    const nameOf = (id: string) => names.get(id) ?? id;
    const named = (ids: string[]) => [...ids].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || nameOf(a).localeCompare(nameOf(b))).map(nameOf);
    const runs: FiveRun[] = merged.map((m, i) => {
        const ids = m.key.split(',');
        // the previous five: the previous run's, or for the first run the game before it (an interruption's five)
        const prevKey = i > 0 ? merged[i - 1].key : m.s > 0 ? keys[m.s - 1] : null;
        const prev = new Set(prevKey ? prevKey.split(',') : ids);
        const cur = new Set(ids);
        return {
            from: games[m.s], to: games[m.e], starts: keys.slice(m.s, m.e + 1).filter((k) => k === m.key).length,
            names: named(ids), in: named(ids.filter((id) => !prev.has(id))), out: named([...prev].filter((id) => !cur.has(id))),
        };
    });
    const last = merged.at(-1);
    return {
        counted: games.length,
        runs,
        current: runs.at(-1) ?? null,
        latest: !!last && keys.at(-1) === last.key,
        before: last && last.s > 0 ? splitSide(games.slice(0, last.s)) : null,
        after: last ? splitSide(games.slice(last.s)) : null,
    };
}
