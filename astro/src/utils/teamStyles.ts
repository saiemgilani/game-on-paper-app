/**
 * How each college football offense plays ('cfb-team-styles'): its first two drives of each half beside the rest, its pace in close
 * games with the opposing defenses taken out, and a style of five numbers with fixed-rule labels and the closest teams. Pure.
 */
import { numberOrNull } from './numberDisplay';

export const STYLES_FIRST_SEASON = 2004;
export const STYLE_VIEWS = ['script', 'tempo', 'style'] as const;
export type StyleView = (typeof STYLE_VIEWS)[number];
/** A team needs this many games for a rank: 2004 and 2005 miss many, and some teams played two in 2020. */
export const STYLE_MIN_GAMES = 4;
/** Fewer teams than this is a season that has not started. */
const MIN_TEAMS = 30;
/**
 * Games of league-average pace added to each defense before an offense is adjusted for it. A defense moves its opponents' pace very
 * little: fitting offense, defense and game effects to every team game's neutral pace (maximum likelihood on espn_cfb_pbp, counted
 * with sportsdataverse-py's own tendencies()) gives a defense standard deviation of 0.60 seconds a play in 2024 (1,546 team games)
 * and 0.45 in 2025 (1,498), against 2.6 for offenses and 3.1 from game to game. That is 26 and 48 games; 2012 and 2013 give 8 and 12.
 * 20 sits between, and also keeps 2020, whose schedule splits into islands, from running away.
 */
export const PACE_PRIOR_GAMES = 20;

const STEMS = {
    first: 'scripted_epa_per_play', rest: 'non_scripted_epa_per_play', firstSuccess: 'scripted_success_rate', restSuccess: 'non_scripted_success_rate',
    firstPoints: 'scripted_pts_per_drive', restPoints: 'non_scripted_pts_per_drive', half1: 'epa_per_play_first_half', half2: 'epa_per_play_second_half',
} as const;
type ScriptKey = keyof typeof STEMS;
const TOTALS = ['scripted_epa', 'scripted_plays', 'non_scripted_epa', 'non_scripted_plays'] as const;
const PACE = ['plays_per_game', 'sec_per_play', 'sec_per_play_neutral', 'def_sec_per_play_neutral'] as const;
const STYLE = ['pass_rate_neutral', 'explosive_rate', 'success_rate', 'go_rate'] as const;
export const STYLE_COLUMNS = ['pos_team_id', 'games', ...Object.values(STEMS), ...Object.values(STEMS).map((c) => `def_${c}`), ...TOTALS, ...PACE, ...STYLE].join(',');

export type TendencyRow = { pos_team_id: number | string; games: number | null } & Record<string, number | string | null>;
export interface StyleTeamRow { team_id: number | string; pos_team: string | null }
export interface StyleGameRow { start_date: string | null; home_id: number | string; away_id: number | string; completed: boolean | null }

export type ScriptLine = Record<ScriptKey, number | null> & { change: number | null; rank: number | null };
export const AXES = ['pace', 'pass', 'explosive', 'success', 'go'] as const;
export type Axis = (typeof AXES)[number];
export interface TeamStyle {
    id: number; name: string; games: number;
    script: { off: ScriptLine; def: ScriptLine };
    /** seconds a play: every drive, the ones that started close, and those with the defenses faced taken out */
    pace: { all: number | null; neutral: number | null; adjusted: number | null; rank: number | null; allowed: number | null; plays: number | null };
    /** null while one of the five is missing */
    style: { values: Record<Axis, number>; /** 1 = the fastest, else the highest; ties share it */ rank: Record<Axis, number>; /** of teams below */ share: Record<Axis, number>; labels: string[]; close: { id: number; name: string }[]; x: number; y: number } | null;
}
export interface TeamStyles {
    teams: TeamStyle[]; short: string[];
    /** every listed offense together: EPA a play on the opening drives and after */
    first: number | null; rest: number | null;
    chart: { xTicks: { v: number; x: number }[]; yTicks: { v: number; y: number }[]; left: number; right: number; top: number; bottom: number } | null;
}

/** Each team's opponents, one entry a game; -1 for one outside `ids`. The schedule holds some games twice: one a pair and day. */
export function opponents(games: readonly StyleGameRow[], ids: ReadonlySet<number>): Map<number, number[]> {
    const out = new Map<number, number[]>([...ids].map((id) => [id, []])), seen = new Set<string>();
    for (const g of games) {
        if (g.completed !== true) continue;
        const h = Number(g.home_id), a = Number(g.away_id), key = `${Math.min(h, a)}:${Math.max(h, a)}:${String(g.start_date).slice(0, 10)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.get(h)?.push(ids.has(a) ? a : -1);
        out.get(a)?.push(ids.has(h) ? h : -1);
    }
    return out;
}

const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
export interface PaceInput { id: number; off: number; def: number }
/** Seconds a play less what the defenses faced usually do to one, each defense in turn less the offenses it faced. */
export function adjustPace(teams: readonly PaceInput[], faced: ReadonlyMap<number, number[]>): Map<number, number> {
    const mo = mean(teams.map((t) => t.off)), md = mean(teams.map((t) => t.def));
    let off = new Map(teams.map((t) => [t.id, t.off - mo])), def = new Map(teams.map((t) => [t.id, 0]));
    const met = (id: number, side: Map<number, number>) => {
        const f = faced.get(id) ?? [];
        return f.length ? f.reduce((s, o) => s + (side.get(o) ?? 0), 0) / f.length : 0;
    };
    for (let k = 0; k < 200; k++) {
        const d = new Map(teams.map((t) => {
            const n = faced.get(t.id)?.length ?? 0;
            return [t.id, (n / (n + PACE_PRIOR_GAMES)) * (t.def - md - met(t.id, off))];
        }));
        const o = new Map(teams.map((t) => [t.id, t.off - mo - met(t.id, d)]));
        const moved = Math.max(...teams.map((t) => Math.abs(o.get(t.id)! - off.get(t.id)!)));
        off = o; def = d;
        if (moved < 1e-9) break;
    }
    const c = mean([...off.values()]);
    return new Map(teams.map((t) => [t.id, mo + off.get(t.id)! - c]));
}

/** The label of each axis at its slow or low end, and at its high one: the bottom and top quarter of the teams. */
const LABELS: Record<Axis, [string, string]> = {
    pace: ['Slow', 'Fast'], pass: ['Run first', 'Pass first'], explosive: ['Few big plays', 'Big plays'], success: ['Falls behind schedule', 'Stays on schedule'], go: ['Kicks on fourth', 'Goes on fourth'],
};
export function styleLabels(share: Record<Axis, number>): string[] {
    return AXES.flatMap((a) => (share[a] >= 0.75 ? [LABELS[a][1]] : share[a] <= 0.25 ? [LABELS[a][0]] : []));
}

export const STYLES_W = 640;
export const STYLES_H = 420;
const LEFT = 48, RIGHT = 14, TOP = 14, BOTTOM = 40;
const round1 = (v: number) => Math.round(v * 10) / 10;
function ticks(low: number, high: number, step: number): number[] {
    const out: number[] = [];
    for (let k = Math.ceil(low / step - 1e-9); k <= Math.floor(high / step + 1e-9); k++) out.push(Number((k * step).toFixed(4)));
    return out;
}

/** 1 for the best of the values that are there; ties share it. */
function ranks(teams: readonly TeamStyle[], of: (t: TeamStyle) => number | null, lowFirst: boolean, set: (t: TeamStyle, rank: number) => void): void {
    const values = teams.map(of).filter((v): v is number => v !== null);
    for (const t of teams) {
        const v = of(t);
        if (v !== null) set(t, 1 + values.filter((o) => (lowFirst ? o < v : o > v)).length);
    }
}

export function teamStyles(rows: readonly TendencyRow[], fbs: readonly StyleTeamRow[], games: readonly StyleGameRow[]): TeamStyles | null {
    const names = new Map(fbs.map((t) => [Number(t.team_id), t.pos_team ?? String(t.team_id)]));
    const unique = new Map<number, TendencyRow>();
    const fields = STYLE_COLUMNS.split(',').filter(k => k !== 'pos_team_id');
    for (const r of rows) {
        const id = Number(r.pos_team_id);
        if (!names.has(id)) continue;
        const prior = unique.get(id);
        if (prior && fields.some(k => prior[k] !== r[k])) return null;
        unique.set(id, r);
    }
    const listed = [...unique.values()];
    const short = listed.filter((r) => (r.games ?? 0) < STYLE_MIN_GAMES).map((r) => names.get(Number(r.pos_team_id))!).sort((a, b) => a.localeCompare(b));
    const full = listed.filter((r) => (r.games ?? 0) >= STYLE_MIN_GAMES);
    if (full.length < MIN_TEAMS) return null;
    const line = (r: TendencyRow, prefix: '' | 'def_'): ScriptLine => {
        const v = Object.fromEntries((Object.keys(STEMS) as ScriptKey[]).map((k) => [k, numberOrNull(r[prefix + STEMS[k]])])) as Record<ScriptKey, number | null>;
        return { ...v, change: v.first === null || v.rest === null ? null : v.rest - v.first, rank: null };
    };
    const timed = full.flatMap((r) => {
        const off = numberOrNull(r.sec_per_play_neutral), def = numberOrNull(r.def_sec_per_play_neutral);
        return off !== null && def !== null ? [{ id: Number(r.pos_team_id), off, def }] : [];
    });
    const adjusted = timed.length ? adjustPace(timed, opponents(games, new Set(timed.map((t) => t.id)))) : new Map<number, number>();
    const teams = full.map((r): TeamStyle => {
        const id = Number(r.pos_team_id);
        return {
            id, name: names.get(id)!, games: r.games!, script: { off: line(r, ''), def: line(r, 'def_') }, style: null,
            pace: {
                all: numberOrNull(r.sec_per_play), neutral: numberOrNull(r.sec_per_play_neutral), adjusted: adjusted.get(id) ?? null, rank: null,
                allowed: numberOrNull(r.def_sec_per_play_neutral), plays: numberOrNull(r.plays_per_game),
            },
        };
    });
    ranks(teams, (t) => t.script.off.first, false, (t, k) => { t.script.off.rank = k; });
    ranks(teams, (t) => t.script.def.first, true, (t, k) => { t.script.def.rank = k; });
    ranks(teams, (t) => t.pace.adjusted, true, (t, k) => { t.pace.rank = k; });
    // The headline describes every ranked offense. A missing numerator or
    // denominator cannot be silently filled with zero for that side.
    const aggregate = (prefix: 'scripted' | 'non_scripted') => {
        let epa = 0, plays = 0;
        for (const r of full) {
            const value = numberOrNull(r[prefix + '_epa']), count = numberOrNull(r[prefix + '_plays']);
            if (value === null || count === null || !Number.isSafeInteger(count) || count < 0 || (!count && value !== 0)) return null;
            epa += value;
            plays += count;
        }
        return plays ? epa / plays : null;
    };

    // the five numbers, for teams that have them all
    const by = new Map(full.map((r) => [Number(r.pos_team_id), r]));
    const styled = teams.flatMap((t) => {
        const r = by.get(t.id)!;
        const v = [t.pace.adjusted, ...STYLE.map(c => {
            const rate = numberOrNull(r[c]);
            return rate !== null && rate >= 0 && rate <= 1 ? rate : null;
        })];
        return v.every((x) => x !== null) ? [{ t, v: v as number[] }] : [];
    });
    let chart: TeamStyles['chart'] = null;
    if (styled.length >= MIN_TEAMS) {
        const n = styled.length, cols = AXES.map((_, k) => styled.map((s) => s.v[k]));
        const mid = cols.map(mean), sd = cols.map((c, k) => Math.sqrt(mean(c.map((x) => (x - mid[k]) ** 2))) || 1);
        const z = new Map(styled.map((s) => [s.t.id, s.v.map((x, k) => (x - mid[k]) / sd[k])]));
        const away = (a: number, b: number) => z.get(a)!.reduce((s, x, k) => s + (x - z.get(b)![k]) ** 2, 0);
        const lowX = Math.floor(Math.min(...cols[1]) * 10 + 1e-9) / 10, highX = Math.ceil(Math.max(...cols[1]) * 10 - 1e-9) / 10;
        const lowY = Math.floor(Math.min(...cols[0])), highY = Math.ceil(Math.max(...cols[0]));
        const right = STYLES_W - RIGHT, bottom = STYLES_H - BOTTOM;
        const x = (v: number) => round1(highX === lowX ? (LEFT + right) / 2 : LEFT + ((v - lowX) / (highX - lowX)) * (right - LEFT));
        // fewer seconds a play sits higher
        const y = (v: number) => round1(highY === lowY ? (TOP + bottom) / 2 : TOP + ((v - lowY) / (highY - lowY)) * (bottom - TOP));
        for (const { t, v } of styled) {
            const share = Object.fromEntries(AXES.map((a, k) => {
                const under = cols[k].filter((o) => (a === 'pace' ? o > v[k] : o < v[k])).length, tied = cols[k].filter((o) => o === v[k]).length - 1;
                return [a, (under + tied / 2) / (n - 1)];
            })) as Record<Axis, number>;
            const rank = Object.fromEntries(AXES.map((a, k) => [a, 1 + cols[k].filter((o) => (a === 'pace' ? o < v[k] : o > v[k])).length])) as Record<Axis, number>;
            t.style = {
                values: Object.fromEntries(AXES.map((a, k) => [a, v[k]])) as Record<Axis, number>, rank, share, labels: styleLabels(share), x: x(v[1]), y: y(v[0]),
                close: styled.filter((o) => o.t.id !== t.id).sort((a, b) => away(t.id, a.t.id) - away(t.id, b.t.id) || a.t.name.localeCompare(b.t.name)).slice(0, 3).map((o) => ({ id: o.t.id, name: o.t.name })),
            };
        }
        chart = { xTicks: ticks(lowX, highX, 0.1).map((v) => ({ v, x: x(v) })), yTicks: ticks(lowY, highY, 2).map((v) => ({ v, y: y(v) })), left: LEFT, right, top: TOP, bottom };
    }
    return { teams, short, first: aggregate('scripted'), rest: aggregate('non_scripted'), chart };
}

export const STYLE_SORTS = { script: ['first', 'rest', 'change', 'points', 'def'], tempo: ['pace', 'all', 'plays', 'allowed'], style: ['pass', 'pace', 'explosive', 'success', 'go'] } as const satisfies Record<StyleView, readonly string[]>;
export type StyleSort = (typeof STYLE_SORTS)[StyleView][number];
export const styleView = (v: string | null): StyleView => STYLE_VIEWS.find((k) => k === v) ?? 'script';
export const styleSort = (view: StyleView, v: string | null): StyleSort => (STYLE_SORTS[view] as readonly StyleSort[]).find((k) => k === v) ?? STYLE_SORTS[view][0];

/** The highest first, or the lowest for a defense's EPA and for seconds a play; a team without the number goes last. */
export function sortStyles(teams: readonly TeamStyle[], view: StyleView, sort: StyleSort): TeamStyle[] {
    const low = view === 'script' ? sort === 'def' : view === 'tempo' ? sort !== 'plays' : sort === 'pace';
    const of = (t: TeamStyle): number | null => {
        if (view === 'script') return sort === 'points' ? t.script.off.firstPoints : sort === 'def' ? t.script.def.first : t.script.off[sort as 'first' | 'rest' | 'change'];
        if (view === 'tempo') return sort === 'pace' ? t.pace.adjusted : t.pace[sort as 'all' | 'plays' | 'allowed'];
        return t.style?.values[sort as Axis] ?? null;
    };
    return [...teams].sort((a, b) => {
        const x = of(a), y = of(b);
        if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0) || a.name.localeCompare(b.name);
        return (low ? x - y : y - x) || a.name.localeCompare(b.name);
    });
}
