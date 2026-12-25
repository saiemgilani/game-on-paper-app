/**
 * ACC-2026-0541's pure steps (/pro/mbb/staff and /pro/wbb/staff): a college staff's scouting report, pregame and postgame
 * sheets, and rotation builder. Every rate, rank and percentile is the producer's (sdv-db's team_season_rates,
 * team_shot_zones, player_value); this picks the ones worth a sentence, sets one team's offense against the other's
 * defense, ranks one game inside its own team's season, and turns a change of minutes into points.
 */
import type { RotationBoxRow } from '../resources/bballScheduleContext';
import type { ShotZoneRow } from '../resources/shotZones';
import type { GameRateRow, TeamSeasonRateRow } from '../resources/teamSeason';
import type { Rotation } from './bballScheduleContext';
import { numberOrNull } from './misc';
import { ordinal } from './rankDisplay';
import type { ScheduleRow } from './teamSeason';

export const SHEETS = ['scout', 'pregame', 'postgame', 'rotation'] as const;
export type Sheet = (typeof SHEETS)[number];
export const SHEET_LABEL: Record<Sheet, string> = { scout: 'Scouting report', pregame: 'Pregame', postgame: 'Postgame', rotation: 'Rotation builder' };
export const parseSheet = (raw: string | null): Sheet => ((SHEETS as readonly string[]).includes(raw ?? '') ? raw as Sheet : 'scout');

export interface Cell { value: number | null; rank: number | null; pct: number | null }
type Row = Record<string, unknown>;
const cellOf = (row: Row, m: string): Cell => ({ value: numberOrNull(row[m]), rank: numberOrNull(row[`${m}_rank`]), pct: numberOrNull(row[`${m}_pct`]) });

const share = (v: number) => `${(v * 100).toFixed(1)}%`;
const perShot = (v: number) => v.toFixed(2);
/** A rank as words: ties share a rank and may sit on a half, which reads as the better place. */
const place = (rank: number) => ordinal(Math.floor(rank));

// ---- Two teams' four factors, one offense against the other defense ----

export const FACTOR_KEYS = ['efg', 'tov', 'orb', 'ft'] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];
interface FactorDef { column: string; label: string; format: (v: number) => string; offense: (v: string) => string; defense: (v: string) => string }
export const FACTOR: Record<FactorKey, FactorDef> = {
    efg: { column: 'efg_pct', label: 'Effective field goals', format: share, offense: (v) => `shoots ${v} effective field goals`, defense: (v) => `allows ${v}` },
    tov: { column: 'tov_pct', label: 'Turnovers', format: share, offense: (v) => `turns it over on ${v} of its possessions`, defense: (v) => `forces turnovers on ${v}` },
    orb: { column: 'orb_pct', label: 'Offensive rebounds', format: share, offense: (v) => `rebounds ${v} of its own misses`, defense: (v) => `gives up ${v}` },
    ft: { column: 'ft_rate', label: 'Free throw attempts per shot', format: perShot, offense: (v) => `takes ${v} free throws a shot`, defense: (v) => `allows ${v}` },
};

export interface FactorMatchup {
    key: FactorKey;
    offense: Cell;
    defense: Cell;
    /** the offense's percentile less the defense's (both 0-100, higher = better for its own team): above 0 favors the offense */
    gap: number | null;
}

/** One team's offense against another's defense, factor by factor. */
export function factorMatchups(offense: TeamSeasonRateRow, defense: TeamSeasonRateRow): FactorMatchup[] {
    return FACTOR_KEYS.map((key) => {
        const o = cellOf(offense, FACTOR[key].column), d = cellOf(defense, `opp_${FACTOR[key].column}`);
        return { key, offense: o, defense: d, gap: o.pct === null || d.pct === null ? null : o.pct - d.pct };
    });
}

/** A percentile gap this wide is worth a sentence: a top-quarter unit against a middling one. */
export const EDGE_GAP = 25;
/** The most keys either team gets. */
const EDGES_SHOWN = 3;

export interface Edge { side: 'us' | 'them'; gap: number; text: string }

/** The widest factor gaps of a game, each team's own first: our offense on their defense, and theirs on ours. */
export function gameEdges(us: { name: string; rates: TeamSeasonRateRow }, them: { name: string; rates: TeamSeasonRateRow }): { us: Edge[]; them: Edge[] } {
    const lines = (o: typeof us, d: typeof us, ours: boolean): Edge[] => factorMatchups(o.rates, d.rates).flatMap((m) => {
        if (m.gap === null || Math.abs(m.gap) < EDGE_GAP || m.offense.value === null || m.defense.value === null || m.offense.rank === null || m.defense.rank === null) return [];
        const f = FACTOR[m.key];
        const text = `${f.label}: ${o.name} ${f.offense(f.format(m.offense.value))} (${place(m.offense.rank)}), and ${d.name} ${f.defense(f.format(m.defense.value))} (${place(m.defense.rank)}).`;
        return [{ side: (m.gap > 0) === ours ? 'us' as const : 'them' as const, gap: Math.abs(m.gap), text }];
    });
    const all = [...lines(us, them, true), ...lines(them, us, false)].sort((a, b) => b.gap - a.gap);
    return { us: all.filter((e) => e.side === 'us').slice(0, EDGES_SHOWN), them: all.filter((e) => e.side === 'them').slice(0, EDGES_SHOWN) };
}

// ---- What to know about one team ----

interface NoteDef { column: string; format: (v: number) => string; high: (v: string) => string; low: (v: string) => string }
/** `high` is said near the top of the producer's percentile, `low` near the bottom. */
const RATE_NOTES: readonly NoteDef[] = [
    { column: 'efg_pct', format: share, high: (v) => `Makes shots: ${v} effective field goals`, low: (v) => `Struggles to make shots: ${v} effective field goals` },
    { column: 'tov_pct', format: share, high: (v) => `Takes care of the ball: turnovers on ${v} of possessions`, low: (v) => `Turns it over: ${v} of possessions` },
    { column: 'orb_pct', format: share, high: (v) => `Crashes the offensive glass: rebounds ${v} of its misses`, low: (v) => `Rarely gets second chances: rebounds ${v} of its misses` },
    { column: 'ft_rate', format: perShot, high: (v) => `Lives at the line: ${v} free throws a shot`, low: (v) => `Rarely gets to the line: ${v} free throws a shot` },
    { column: 'opp_efg_pct', format: share, high: (v) => `Hard to score on: allows ${v} effective field goals`, low: (v) => `Can be shot over: allows ${v} effective field goals` },
    { column: 'opp_tov_pct', format: share, high: (v) => `Forces turnovers: ${v} of opponents' possessions`, low: (v) => `Puts little pressure on the ball: turnovers on ${v} of opponents' possessions` },
    { column: 'opp_orb_pct', format: share, high: (v) => `Finishes defensive possessions: opponents rebound only ${v} of their misses`, low: (v) => `Can be beaten on the glass: opponents rebound ${v} of their misses` },
    { column: 'opp_ft_rate', format: perShot, high: (v) => `Defends without fouling: opponents take ${v} free throws a shot`, low: (v) => `Puts opponents on the line: they take ${v} free throws a shot` },
    { column: 'pace', format: (v) => v.toFixed(1), high: (v) => `Plays fast: ${v} possessions a game`, low: (v) => `Plays slow: ${v} possessions a game` },
];
const ZONE_NOTES: readonly NoteDef[] = [
    { column: 'rim_freq', format: share, high: (v) => `Attacks the rim: ${v} of its shots`, low: (v) => `Rarely gets to the rim: ${v} of its shots` },
    { column: 'corner_3_freq', format: share, high: (v) => `Hunts corner 3s: ${v} of its shots`, low: (v) => `Takes few corner 3s: ${v} of its shots` },
    { column: 'above_break_3_freq', format: share, high: (v) => `Fires 3s from above the break: ${v} of its shots`, low: (v) => `Takes few 3s from above the break: ${v} of its shots` },
    { column: 'rim_fg_pct', format: share, high: (v) => `Finishes at the rim: ${v}`, low: (v) => `Struggles to finish at the rim: ${v}` },
    { column: 'opp_rim_freq', format: share, high: (v) => `Lets opponents get to the rim: ${v} of their shots`, low: (v) => `Keeps opponents away from the rim: ${v} of their shots` },
    { column: 'opp_rim_fg_pct', format: share, high: (v) => `Protects the rim: opponents make ${v} there`, low: (v) => `Gives up easy finishes: opponents make ${v} at the rim` },
    { column: 'opp_corner_3_freq', format: share, high: (v) => `Leaves the corners open: ${v} of opponents' shots are corner 3s`, low: (v) => `Takes the corners away: ${v} of opponents' shots are corner 3s` },
    { column: 'opp_above_break_3_freq', format: share, high: (v) => `Allows 3s from above the break: ${v} of opponents' shots`, low: (v) => `Runs shooters off the line: ${v} of opponents' shots are 3s from above the break` },
];
/** The top and bottom of Division I a note is drawn from, in percentile points. */
export const NOTE_TAIL = 15;
const NOTES_SHOWN = 8;

/** The traits at the edges of Division I, the most unusual first; a team with none is a team with no extremes. */
export function scoutNotes(rates: TeamSeasonRateRow | null, zones: ShotZoneRow | null): string[] {
    const from = (row: Row | null, defs: readonly NoteDef[]) => (row === null ? [] : defs.flatMap((d) => {
        const c = cellOf(row, d.column);
        if (c.value === null || c.rank === null || c.pct === null) return [];
        const tail = Math.min(c.pct, 100 - c.pct);
        if (tail > NOTE_TAIL) return [];
        return [{ tail, text: `${(c.pct > 50 ? d.high : d.low)(d.format(c.value))} (${place(c.rank)}).` }];
    }));
    return [...from(rates, RATE_NOTES), ...from(zones, ZONE_NOTES)].sort((a, b) => a.tail - b.tail).slice(0, NOTES_SHOWN).map((n) => n.text);
}

// ---- Who plays ----

/** The columns read of `player_value`: box BPM, points per 100 possessions above an average Division I player. */
export interface PlayerValueRow { player_id: number | string; player: string | null; min: number | null; box_bpm: number | null; qualified: boolean | string | null }

export interface RotationLine {
    id: string;
    name: string;
    gp: number;
    gs: number;
    mpg: number;
    /** minutes per team game over the last `RECENT` games with a box score, a game missed counting as 0 */
    recent: number;
    bpm: number | null;
    /** the producer's minutes floor for a ranked box BPM */
    qualified: boolean;
}
export const RECENT = 5;

/** The rotation with each player's box BPM and recent minutes, most minutes first. */
export function rotationLines(rot: Rotation, values: readonly PlayerValueRow[]): RotationLine[] {
    const valueOf = new Map(values.map((v) => [String(v.player_id), v]));
    const last = Math.max(0, rot.games.length - RECENT), span = rot.games.length - last;
    return rot.players.map((p) => {
        const v = valueOf.get(p.id);
        const recent = p.minutes.slice(last).reduce<number>((t, m) => t + (m ?? 0), 0);
        return { id: p.id, name: v?.player || p.name, gp: p.gp, gs: p.gs, mpg: p.mpg, recent: span > 0 ? recent / span : 0, bpm: numberOrNull(v?.box_bpm), qualified: v?.qualified === true || v?.qualified === 'true' };
    });
}

// ---- The rotation builder ----

/** Five players for forty minutes. */
export const TEAM_MINUTES = 200;
export const GAME_MINUTES = 40;
/**
 * How much of the box-BPM change shows up on the scoreboard, men's and women's. Measured on every Division I game between two rated teams in
 * 2024-25 and 2025-26: each side's box BPM weighted by the minutes its available players usually play, less the same at full
 * strength, against the final margin with the season ratings and home court held. The slope was 0.504 (SE 0.129, 5,750 games)
 * and 0.849 (SE 0.123, 5,747 games), 0.685 pooled (SE 0.09), so a full point of box BPM is worth about 0.7. With it, games
 * where the change was two points or more were missed by 7.96 instead of 8.09 (389 games) and 7.87 instead of 8.07 (483).
 * The same measure on the women's games of 2023-24 to 2025-26 gave 0.533 (SE 0.125, 5,553 games), 0.585 (0.128, 5,584) and
 * 0.857 (0.126, 5,617), 0.658 pooled (SE 0.073), so the women's page uses the same 0.7: the 1,507 games with a change of two
 * points or more were missed by 8.69 instead of 8.84.
 * Both were measured from players who missed games, on full-season values.
 */
export const MINUTES_SLOPE = 0.7;

export interface PlanPlayer { id: string; name: string; usual: number; recent: number; bpm: number | null; qualified: boolean }
export type Minutes = Record<string, number>;

/** Whole minutes in proportion to `weights` that add up to `total`, none above `cap`; the largest remainders round up. */
export function shareMinutes(weights: readonly number[], total: number, cap: number | readonly number[] = GAME_MINUTES): number[] {
    const capOf = (i: number) => (typeof cap === 'number' ? cap : cap[i]);
    const out = weights.map(() => 0);
    let left = total, open = weights.map((_, i) => i).filter((i) => weights[i] > 0 && capOf(i) > 0);
    // players who reach the cap keep it, and what they could not take goes round again
    while (open.length > 0 && left > 0) {
        const sum = open.reduce((t, i) => t + weights[i], 0);
        const over = open.filter((i) => (weights[i] / sum) * left >= capOf(i));
        if (over.length === 0) break;
        for (const i of over) { out[i] = capOf(i); left -= out[i]; }
        open = open.filter((i) => !over.includes(i));
    }
    if (open.length === 0 || left <= 0) return out;
    const sum = open.reduce((t, i) => t + weights[i], 0);
    const exact = new Map(open.map((i) => [i, (weights[i] / sum) * left]));
    for (const i of open) out[i] = Math.floor(exact.get(i)!);
    let spare = left - open.reduce((t, i) => t + out[i], 0);
    for (const i of [...open].sort((a, b) => (exact.get(b)! % 1) - (exact.get(a)! % 1) || a - b)) {
        if (spare <= 0) break;
        if (out[i] < capOf(i)) { out[i]++; spare--; }
    }
    return out;
}

/** The players a plan can use, with their usual and recent minutes made to fill one forty-minute game. */
export function planPlayers(lines: readonly RotationLine[], teamGames: number): PlanPlayer[] {
    const perGame = (l: RotationLine) => (teamGames > 0 ? (l.mpg * l.gp) / teamGames : 0);
    const kept = lines.filter((l) => perGame(l) >= 1 || l.recent >= 1);
    const usual = shareMinutes(kept.map(perGame), TEAM_MINUTES), recent = shareMinutes(kept.map((l) => l.recent), TEAM_MINUTES);
    return kept.map((l, i) => ({ id: l.id, name: l.name, usual: usual[i], recent: recent[i], bpm: l.bpm, qualified: l.qualified }));
}

export const planTotal = (players: readonly PlanPlayer[], minutes: Minutes): number => players.reduce((t, p) => t + (minutes[p.id] ?? 0), 0);

/** The plan with one player out: those minutes go to the others in proportion to what they already have, nobody past forty. */
export function without(players: readonly PlanPlayer[], minutes: Minutes, id: string): Minutes {
    const freed = minutes[id] ?? 0;
    const others = players.filter((p) => p.id !== id && (minutes[p.id] ?? 0) > 0);
    const extra = shareMinutes(others.map((p) => minutes[p.id]), freed, others.map((p) => GAME_MINUTES - minutes[p.id]));
    return { ...minutes, [id]: 0, ...Object.fromEntries(others.map((p, i) => [p.id, minutes[p.id] + extra[i]])) };
}

/**
 * Points the plan adds to (or takes from) the margin the ratings expect at the usual minutes. `scale` turns points per 100
 * possessions into points in a game (possessions / 100). A player with no box BPM counts as an average Division I player.
 */
export function planChange(players: readonly PlanPlayer[], minutes: Minutes, scale: number): number {
    const per100 = players.reduce((t, p) => t + (p.bpm ?? 0) * ((minutes[p.id] ?? 0) - p.usual), 0) / GAME_MINUTES;
    return MINUTES_SLOPE * per100 * scale;
}

/** The plan as an address holds it (`id.minutes` joined by `_`), only the players moved off their usual minutes; '' for none. */
export const encodePlan = (players: readonly PlanPlayer[], minutes: Minutes): string =>
    players.filter((p) => (minutes[p.id] ?? 0) !== p.usual).map((p) => `${p.id}.${minutes[p.id] ?? 0}`).join('_');
/** The usual minutes with an address's changes; an unknown player or a number outside 0 to 40 is left out. */
export function decodePlan(players: readonly PlanPlayer[], raw: string | null): Minutes {
    const out: Minutes = Object.fromEntries(players.map((p) => [p.id, p.usual]));
    for (const part of (raw ?? '').split('_')) {
        const m = /^(\d{1,12})\.(\d{1,2})$/.exec(part);
        if (m && Object.hasOwn(out, m[1]) && Number(m[2]) <= GAME_MINUTES) out[m[1]] = Number(m[2]);
    }
    return out;
}

// ---- After a game ----

export interface GameLine {
    label: string;
    value: string;
    /** the team's season average, null when the producer has none */
    season: string | null;
    /** the game's place among the team's own, 1 = its best; null where only this game's number is held */
    place: number | null;
    of: number;
    /** this game against the season average, from the team's side */
    better: boolean | null;
}
interface GameLineDef { column: keyof GameRateRow; season: string; label: string; format: (v: number) => string; high: boolean }
const one = (v: number) => v.toFixed(1);
const OWN: readonly GameLineDef[] = [
    { column: 'off_rtg', season: 'off_rtg', label: 'Points per 100 possessions', format: one, high: true },
    { column: 'efg_pct', season: 'efg_pct', label: 'Effective field goals', format: share, high: true },
    { column: 'tov_pct', season: 'tov_pct', label: 'Turnovers', format: share, high: false },
    { column: 'orb_pct', season: 'orb_pct', label: 'Offensive rebounds', format: share, high: true },
    { column: 'ft_rate', season: 'ft_rate', label: 'Free throw attempts per shot', format: perShot, high: true },
];
/** the one defensive number the team's own rows carry */
const DEF_RATING: GameLineDef = { column: 'def_rtg', season: 'def_rtg', label: 'Points per 100 possessions', format: one, high: false };
/** the rest of the defense is the opponent's row */
const ALLOWED: readonly GameLineDef[] = [
    { column: 'efg_pct', season: 'opp_efg_pct', label: 'Effective field goals', format: share, high: false },
    { column: 'tov_pct', season: 'opp_tov_pct', label: 'Turnovers forced', format: share, high: true },
    { column: 'orb_pct', season: 'opp_orb_pct', label: 'Offensive rebounds', format: share, high: false },
    { column: 'ft_rate', season: 'opp_ft_rate', label: 'Free throw attempts per shot', format: perShot, high: false },
];

/** One game's four factors on both ends against the season: `mine` and `theirs` are the game's two rows, `games` the team's schedule. */
export function gameLines(mine: GameRateRow, theirs: GameRateRow | null, season: TeamSeasonRateRow | null, games: readonly ScheduleRow[]): { offense: GameLine[]; defense: GameLine[] } {
    const line = (d: GameLineDef, row: GameRateRow, others: readonly number[]): GameLine[] => {
        const v = numberOrNull(row[d.column]);
        if (v === null) return [];
        const avg = season === null ? null : numberOrNull((season as Row)[d.season]);
        const ahead = others.filter((o) => (d.high ? o > v : o < v)).length;
        return [{ label: d.label, value: d.format(v), season: avg === null ? null : d.format(avg), place: others.length > 0 ? ahead + 1 : null, of: others.length, better: avg === null || avg === v ? null : (v > avg) === d.high }];
    };
    const column = (c: keyof GameRateRow) => games.flatMap((g) => { const v = numberOrNull(g.rates?.[c]); return v === null ? [] : [v]; });
    return {
        offense: OWN.flatMap((d) => line(d, mine, column(d.column))),
        defense: [...line(DEF_RATING, mine, column('def_rtg')), ...(theirs === null ? [] : ALLOWED.flatMap((d) => line(d, theirs, [])))],
    };
}

/** The result in a sentence or two: the score, and how far it sat from the pregame projection (points, the team's side). */
export function resultLine(game: Pick<ScheduleRow, 'teamScore' | 'oppScore'>, team: string, opponent: string, projected: number | null): string | null {
    if (game.teamScore === null || game.oppScore === null) return null;
    const margin = game.teamScore - game.oppScore;
    const score = `${team} ${margin > 0 ? 'beat' : margin < 0 ? 'lost to' : 'tied'} ${opponent} ${Math.max(game.teamScore, game.oppScore)}-${Math.min(game.teamScore, game.oppScore)}.`;
    if (projected === null) return score;
    const off = margin - projected;
    const expected = Math.abs(projected) < 0.05 ? 'The pregame projection was even' : `The pregame projection had ${projected > 0 ? team : opponent} by ${Math.abs(projected).toFixed(1)}`;
    return `${score} ${expected}, so ${team} finished ${Math.abs(off) < 0.05 ? 'on it' : `${Math.abs(off).toFixed(1)} points ${off > 0 ? 'better' : 'worse'}`}.`;
}

/** One player's line in one game (ESPN's `player_box`). */
export interface GameBoxRow extends RotationBoxRow {
    team_id: number | string;
    athlete_display_name: string | null;
    points: number | null;
    rebounds: number | null;
    assists: number | null;
    steals: number | null;
    blocks: number | null;
    turnovers: number | null;
    fouls: number | null;
    field_goals_made: number | null;
    field_goals_attempted: number | null;
    three_point_field_goals_made: number | null;
    three_point_field_goals_attempted: number | null;
    free_throws_made: number | null;
    free_throws_attempted: number | null;
}

/** The team's players who got in, starters first, then by minutes. */
export function gameBox(rows: readonly GameBoxRow[], teamId: number): (GameBoxRow & { min: number; started: boolean })[] {
    return rows
        .filter((r) => Number(r.team_id) === teamId)
        .map((r) => ({ ...r, min: numberOrNull(r.minutes) ?? 0, started: r.starter === true || r.starter === 'true' }))
        .filter((r) => r.min > 0)
        .sort((a, b) => Number(b.started) - Number(a.started) || b.min - a.min);
}

/** The team's finished games before now, newest first. */
export const lastGames = (rows: readonly ScheduleRow[], n = RECENT): ScheduleRow[] => rows.filter((g) => g.completed && g.teamScore !== null && g.oppScore !== null).slice(-n).reverse();
