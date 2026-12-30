/**
 * The past college seasons most like a player's ('cfb-similar-seasons'): same position, compared on volume, efficiency and share of
 * the offense per game. Each measure is put on the scale of its own season and position (how many standard deviations from the
 * average regular), so 2014 and 2026 compare fairly, and every measure counts the same. Pure: resources/cfbSimilarSeasons.ts reads
 * the pool.
 *
 * The match percent is 100 when the two seasons are the same on every measure and 0 when they are as far apart as two players picked
 * at random (whose standardized measures differ by the square root of 2 on average). It is a distance, not a forecast.
 *
 * Receivers are compared on catches, never targets: from 2021 to 2024 ESPN's play text names the target on too few incompletions.
 */
import { numberOrNull } from './numberDisplay';

/** The first season the pool holds: sdv-py's usage table is sound from here for every position. */
export const SIMILAR_FIRST_SEASON = 2014;
export const SIMILAR_FREE = 3;
export const SIMILAR_PLUS = 10;
/** a season with fewer regulars than this (the first weeks of a new one) has no scale to stand on */
const MIN_COHORT = 30;

export type SimilarGroup = 'QB' | 'RB' | 'WR' | 'TE';
export type SimilarFormat = 'rate' | 'percent' | 'epa';
export interface SimilarMeasure { key: string; label: string; format: SimilarFormat; of: (r: SimilarRow) => number | null }
/** One pool row: the Data API's columns, plus a quarterback's rushing (joined by the resource). */
export type SimilarRow = Record<string, unknown> & { season: number; player_id: string | number };

const per = (n: unknown, d: unknown) => { const a = numberOrNull(n), b = numberOrNull(d); return a === null || !b ? null : a / b; };
const RECEIVER: SimilarMeasure[] = [
    { key: 'rec', label: 'Catches/G', format: 'rate', of: (r) => per(r.receptions, r.games) },
    { key: 'yds', label: 'Rec Yds/G', format: 'rate', of: (r) => per(r.receiving_yards, r.games) },
    { key: 'ypr', label: 'Yds/Catch', format: 'rate', of: (r) => per(r.receiving_yards, r.receptions) },
    { key: 'fds', label: '1st Down %', format: 'percent', of: (r) => numberOrNull(r.first_down_share) },
    { key: 'td', label: 'TD/G', format: 'epa', of: (r) => per(r.touchdowns, r.games) },
    { key: 'ru', label: 'Rushes/G', format: 'rate', of: (r) => per(r.rushes, r.games) },
];
const RUSHES: SimilarMeasure = { key: 'ru', label: 'Rushes/G', format: 'rate', of: (r) => per(r.rushes, r.games) };
export const SIMILAR_MEASURES: Record<SimilarGroup, SimilarMeasure[]> = {
    QB: [
        { key: 'db', label: 'Dropbacks/G', format: 'rate', of: (r) => per(r.dropbacks, r.games) },
        { key: 'epa', label: 'EPA/DB', format: 'epa', of: (r) => numberOrNull(r.EPAplay) },
        { key: 'sr', label: 'Success', format: 'percent', of: (r) => numberOrNull(r.success) },
        { key: 'cmp', label: 'Comp %', format: 'percent', of: (r) => numberOrNull(r.comppct) },
        { key: 'ypd', label: 'Yds/DB', format: 'rate', of: (r) => numberOrNull(r.yardsdropback) },
        { key: 'sack', label: 'Sack %', format: 'percent', of: (r) => per(r.sacked, r.dropbacks) },
        { key: 'int', label: 'INT %', format: 'percent', of: (r) => per(r.pass_int, r.dropbacks) },
        RUSHES,
        { key: 'ry', label: 'Rush Yds/G', format: 'rate', of: (r) => per(r.rush_yards, r.games) },
    ],
    RB: [
        RUSHES,
        { key: 'ypc', label: 'Yds/Rush', format: 'rate', of: (r) => per(r.rush_yards, r.rushes) },
        { key: 'epa', label: 'EPA/Rush', format: 'epa', of: (r) => per(r.rush_epa, r.rushes) },
        { key: 'fds', label: '1st Down %', format: 'percent', of: (r) => numberOrNull(r.first_down_share) },
        { key: 'td', label: 'TD/G', format: 'epa', of: (r) => per(r.touchdowns, r.games) },
        { key: 'rec', label: 'Catches/G', format: 'rate', of: (r) => per(r.receptions, r.games) },
    ],
    WR: RECEIVER,
    TE: RECEIVER,
};
/** The pool's floor: the column the read filters on, and how the page says it. */
export const SIMILAR_FLOOR: Record<SimilarGroup, { column: string; min: number; noun: string }> = {
    QB: { column: 'dropbacks', min: 100, noun: 'dropbacks' }, RB: { column: 'rushes', min: 75, noun: 'rushes' },
    WR: { column: 'receptions', min: 25, noun: 'catches' }, TE: { column: 'receptions', min: 15, noun: 'catches' },
};
export const similarGroup = (position: string | null | undefined): SimilarGroup | null => {
    const p = (position ?? '').toUpperCase();
    return p === 'QB' || p === 'WR' || p === 'TE' ? p : p === 'RB' || p === 'FB' || p === 'HB' || p === 'TB' ? 'RB' : null;
};

export interface SimilarSeason {
    id: string; name: string; season: number; teamId: string; team: string;
    /** 0-100; null on his own row */
    match: number | null;
    /** the measure the two seasons differ on most, null on his own row */
    differs: string | null;
    values: Record<string, number | null>;
}
export interface SimilarSeasons { measures: SimilarMeasure[]; own: SimilarSeason; matches: SimilarSeason[]; pool: number; firstSeason: number }

/** Null when his season is not in the pool (under the floor, or the season is too young to have a scale). */
export function similarSeasons(rows: readonly SimilarRow[], group: SimilarGroup, playerId: string, season: number, count = SIMILAR_PLUS): SimilarSeasons | null {
    const measures = SIMILAR_MEASURES[group];
    const floor = SIMILAR_FLOOR[group];
    // two rows for one player-season are one player whose plays were split between teams by the text: the bigger row is his season
    const bySeason = new Map<string, SimilarRow>();
    const disputed = new Set<string>();
    const validId = (v: unknown) => /^[1-9]\d*$/.test(String(v)) && Number.isSafeInteger(Number(v));
    for (const r of rows) {
        const size = numberOrNull(r[floor.column]) ?? 0, k = `${r.player_id}:${r.season}`;
        if (!validId(r.player_id) || !validId(r.pos_team_id) || !/^\d{4}$/.test(String(r.season))
            || Number(r.season) < SIMILAR_FIRST_SEASON || !Number.isSafeInteger(size) || size < floor.min) continue;
        const prior = bySeason.get(k), previous = numberOrNull(prior?.[floor.column]) ?? 0;
        if (!prior || size > previous) {
            bySeason.set(k, r);
            disputed.delete(k);
        } else if (size === previous && (String(prior.pos_team_id) !== String(r.pos_team_id)
            || measures.some(m => m.of(r) !== m.of(prior)))) {
            disputed.add(k);
        }
    }
    const all = [...bySeason].flatMap(([k, row]) => {
        const games = numberOrNull(row.games);
        if (disputed.has(k) || games === null || !Number.isSafeInteger(games) || games <= 0) return [];
        const v = measures.map(m => m.of(row));
        const complete = v.every((n, i): n is number => n !== null && Number.isFinite(n)
            && (measures[i].format !== 'percent' || (n >= 0 && n <= 1)));
        return complete ? [{ row, v }] : [];
    });
    const cohorts = new Map<number, { row: SimilarRow; v: number[] }[]>();
    for (const x of all) {
        const y = Number(x.row.season);
        if (!cohorts.has(y)) cohorts.set(y, []);
        cohorts.get(y)!.push(x);
    }
    const scaled: { row: SimilarRow; v: number[]; z: number[] }[] = [];
    for (const cohort of cohorts.values()) {
        if (cohort.length < MIN_COHORT) continue;
        const mean = measures.map((_, i) => cohort.reduce((s, x) => s + x.v[i], 0) / cohort.length);
        const sd = measures.map((_, i) => Math.sqrt(cohort.reduce((s, x) => s + (x.v[i] - mean[i]) ** 2, 0) / (cohort.length - 1)));
        for (const x of cohort) scaled.push({ ...x, z: x.v.map((v, i) => (sd[i] > 0 ? (v - mean[i]) / sd[i] : 0)) });
    }
    const self = scaled.find((x) => String(x.row.player_id) === playerId && Number(x.row.season) === season);
    if (!self) return null;
    const shape = (x: { row: SimilarRow; v: number[] }, match: number | null, differs: string | null): SimilarSeason => ({
        id: String(x.row.player_id), name: String(x.row.player_name ?? ''), season: Number(x.row.season),
        teamId: String(x.row.pos_team_id ?? ''), team: String(x.row.pos_team ?? ''), match, differs,
        values: Object.fromEntries(measures.map((m, i) => [m.key, x.v[i]])),
    });
    const matches = scaled.filter((x) => String(x.row.player_id) !== playerId).map((x) => {
        const gaps = x.z.map((z, i) => Math.abs(z - self.z[i]));
        return { x, distance: Math.sqrt(gaps.reduce((s, g) => s + g * g, 0) / gaps.length), differs: measures[gaps.indexOf(Math.max(...gaps))].label };
    }).sort((a, b) => a.distance - b.distance || Number(b.x.row.season) - Number(a.x.row.season) || String(a.x.row.player_id).localeCompare(String(b.x.row.player_id)))
        .slice(0, count).map(({ x, distance, differs }) => shape(x, Math.max(0, Math.round((1 - distance / Math.SQRT2) * 100)), differs));
    return { measures, own: shape(self, null, null), matches, pool: scaled.length, firstSeason: Math.min(...scaled.map((x) => Number(x.row.season))) };
}

/** What the page gets: `found` is null when his season is not in the pool. */
export interface SimilarRead { group: SimilarGroup; found: SimilarSeasons | null }
