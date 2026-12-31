export function roundNumber(value: string | number | undefined | null, power10: number, fixed: number): string {
    if (typeof value == "number") {
        value = `${value}`;
    }
    // round once, at the printed precision: rounding to power10 then toFixed(fixed) rounds twice (4.946 -> 4.95 -> "5.0")
    const p = Math.min(power10, fixed)
    const x = parseFloat(value || "0")
    // half away from zero for either sign (-0.25 -> "-0.3", as 0.25 -> "0.3"); Math.round alone rounds -2.5 up to -2
    // toPrecision(12) first drops float noise: 0.5495 * 100 is 54.949999..., which must still round to 55.0. Past 1e11
    // the scaled value has more than 12 integer digits, which toPrecision(12) would drop, so it is left as is there.
    const scaled = Math.abs(x) * Math.pow(10, p)
    const out = (Math.sign(x) * Math.round(scaled < 1e11 ? Number(scaled.toPrecision(12)) : scaled) / Math.pow(10, p)).toFixed(fixed)
    // toFixed keeps the sign of a value that rounds to zero ("-0", "-0.00")
    return /^-0(\.0*)?$/.test(out) ? out.slice(1) : out
}

/** A win probability or its change as the tables print it, "-" where the model has none. */
export const wpPercent = (v: number | null | undefined): string => (v == null ? '-' : `${roundNumber(v * 100, 3, 1)}%`);

/** The change between two numbers as the page prints them, so a row adds up: 9.96 to 10.44 prints 10.0 and 10.4, a change of 0.4. */
export const printedChange = (before: number, after: number, fixed: number): number => Number(roundNumber(after, fixed, fixed)) - Number(roundNumber(before, fixed, fixed));

/** Treat missing or malformed producer values as absent. */
export function numberOrNull(v: unknown): number | null {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    // the WHOLE string or nothing: `parseFloat` reads a numeric prefix, so a
    // malformed producer value ("12abc") used to render and aggregate as 12
    const text = v.trim();
    if (text === '' || text === 'NA') return null;
    const x = Number(text);
    return Number.isFinite(x) ? x : null;
}
