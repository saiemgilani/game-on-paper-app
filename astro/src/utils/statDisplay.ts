import { numberOrNull, roundNumber } from './numberDisplay';

/**
 * A player stat as the tables print it (times `multiplier`, `roundNumber`, then `suffix`), or '' when the producer
 * has no value: null, "NA" or anything else that reads as NaN or Infinity. A table cell holding it is blank, as the
 * consistency columns' cells are, never "NaN", "NaN%" or a 0 the producer never published. A value is read by
 * `numberOrNull` (the whole string or nothing), so a malformed "12abc" is blank too, not 12. A value so large that
 * `roundNumber`'s `x * 10 ** power10` overflows is blank too, never "Infinity".
 */
export function formatStat(value: unknown, power10: number, fixed: number, multiplier = 1, suffix = ''): string {
    const v = numberOrNull(value);
    const scaled = v === null ? NaN : v * multiplier;
    return Number.isFinite(scaled * 10 ** power10) ? roundNumber(scaled, power10, fixed) + suffix : '';
}

/**
 * A whole count (yards, plays, games) as the football stat surfaces print it: grouped by thousands with
 * `toLocaleString('en-US')` ("4,191") when `group` is on ('football-count-grouping', read per request by the caller),
 * else the value exactly as it came, so a render with the flag off is byte-for-byte today's. A rate or a decimal never
 * goes through it. A value that is not a finite number (null, '', "NA") also comes back unchanged.
 */
export function groupCount<T>(value: T, group: boolean): T | string {
    if (!group) return value;
    const v = numberOrNull(value);
    // a whole count only: a fractional value (never expected in a count) is left as it came rather than cut to 3 decimals
    return v === null || !Number.isInteger(v) ? value : v.toLocaleString('en-US');
}

/** A leader line ("0.42 EPA/play, 70 rec, 819 yds"): its parts joined by ", ", a part that is '' (a rate the
 *  producer did not publish, from `formatStat`) left out rather than printed as 0.00 or NaN. */
export function statLine(...parts: string[]): string {
    return parts.filter((s) => s !== '').join(', ');
}

/**
 * A usable number, or null. The one guard for "did this field carry a number":
 * null, undefined, "", "NA" and anything non-finite (NaN, Infinity) read null.
 * Every caller that used to re-declare its own finite-number check uses this.
 */
export function finiteNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '' || value === 'NA') return null;
    const n = typeof value === 'number' ? value : parseFloat(String(value));
    return Number.isFinite(n) ? n : null;
}

/** A rate stored as a fraction, in percentage points. Null stays null. */
export function toPercent(value: unknown): number | null {
    const n = finiteNumber(value);
    return n === null ? null : n * 100;
}

/**
 * Yards per play for one team's box-score row, sack yardage included.
 *
 * The payload's `yards_per_play` is the processor's statYardage over scrimmage
 * plays (interception returns zeroed), so the yards a sack lost are in it, as they
 * are in SDV's season `yardsplay` and the percentiles the Binion box ranks against.
 * `(pass_yards + rush_yards) / scrimmage_plays` is not the same number: those two
 * are the parsed receiving and rushing yards, a sack is a dropback with neither,
 * and the sum reads high by what the sacks lost (2025: 1,507 of 1,912 team-games
 * had a sack; 0.20 yards per play on average, 1.57 at most).
 *
 * Null when the team has no scrimmage plays, so a table prints a dash, not 0.00.
 */
export function offenseYardsPerPlay(team: Record<string, unknown> | null | undefined): number | null {
    const plays = numberOrNull(team?.scrimmage_plays);
    if (!plays) return null;
    const perPlay = numberOrNull(team?.yards_per_play);
    if (perPlay !== null) return perPlay;
    const yards = numberOrNull(team?.off_yards);
    return yards === null ? null : yards / plays;
}

/** A numeric cell: `roundNumber` when there is a number, an em dash when there is not. */
export function formatNumber(v: unknown, fixed: number, power10: number = 2): string {
    const x = numberOrNull(v);
    return x === null ? "—" : roundNumber(x, power10, fixed);
}

/** A 0-1 rate as a percentage ("48.0%"), or an em dash when absent. */
export function formatPercent(v: unknown, fixed: number = 1): string {
    const x = numberOrNull(v);
    return x === null ? "—" : `${roundNumber(x * 100, 2, fixed)}%`;
}

/**
 * How a producer metric prints in a table cell, by kind: rates as percentages,
 * counts to one or two places, and drive start (yards to goal) as a yardline,
 * the way the game page's box score prints it. One spec, so tables that show the
 * same kind of number cannot drift apart.
 */
export const METRIC_FORMATS = {
    pct: { multiplier: 100, fixed: 1, suffix: '%' },
    num1: { multiplier: 1, fixed: 1, suffix: '' },
    num2: { multiplier: 1, fixed: 2, suffix: '' },
    // "Own 28" / "Opp 44" in whole yards; `fixed` is for a margin, which is a
    // distance between two starts rather than a spot, so it prints as signed yards
    yardline: { multiplier: 1, fixed: 1, suffix: '' },
} as const;
export type MetricFormat = keyof typeof METRIC_FORMATS;

/** A metric cell per `METRIC_FORMATS`: an em dash when absent, signed when it is a margin. */
export function formatMetricValue(value: unknown, format: MetricFormat, signed = false): string {
    const x = numberOrNull(value);
    if (x === null) return "—";
    if (format === 'yardline' && !signed) return `${x >= 50 ? "Own" : "Opp"} ${roundNumber(x >= 50 ? 100 - x : x, 2, 0)}`;
    const { multiplier, fixed, suffix } = METRIC_FORMATS[format];
    const shown = multiplier * x;
    return (signed ? generateMarginalString(shown, 2, fixed) : roundNumber(shown, 2, fixed)) + suffix;
}

/**
 * Decimal places for a metric cell: an explicit 0 means zero places, a missing
 * value means one. Shared by both BinionBoxScore twins so the guard cannot
 * drift between them (`decimalPoints || 1` silently turns an explicit 0 into 1).
 */
export function metricDecimalPoints(decimalPoints: number | null | undefined): number {
    return decimalPoints ?? 1;
}

export function generateMarginalString(input: number | undefined | null, power10: number, fixed: number): string {
    if (!input && input != 0) {
        return "N/A";
    }

    if (input >= 0) {
        return `+${roundNumber(input, power10, fixed)}`;
    } else {
        return roundNumber(input, power10, fixed);
    }
}
