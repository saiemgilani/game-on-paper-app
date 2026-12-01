/**
 * Rush rows over the plays that carry EPA.
 *
 * The processor's rusher box (sportsdataverse `create_box_score`, re-run per window by
 * python/span_box.py) counts every rush-flagged play in Car / Yds / YPC (`yds_rushed.mean()`).
 * A sack the college parser files as a QB carry, or a kneel, is one of those plays though it is
 * not a scrimmage rush, so a row can carry plays the advanced box's convention would not count
 * (and the rows' rates can disagree): a college sack filed as a QB rush (game 401858540, Bryce Underwood:
 * Game 1.71 = 12 yds / 7 car next to EPA/play 0.09 = 0.37 / 4; 2nd quarter "2 car,
 * -16 yds, EPA 0.00, EPA/play -") or an NFL kneel (401671789, Patrick Mahomes).
 *
 * The advanced box's convention is that a sack is a dropback, not a carry, and a kneel is
 * not a scrimmage rush (utils/officialBox.ts). So each row drops those plays: Car and Yds
 * lose them, YPC is recomputed over the same plays as EPA/play, and a row left with no
 * carry is dropped (on the Game window ESPN's line for that player still renders, from
 * utils/officialBox.ts, exactly as for any player the play-by-play has no line for).
 *
 * Which plays: decided by the play's type (sack flags, a non-scrimmage play, a kneel), never by a
 * missing EPA alone. sdv-py zero-fills a null EPA before it aggregates (football/box.py
 * fill_missing), so a designed run with no EPA is a real carry at EPA 0 and stays.
 *
 * A row is changed only when the result agrees with the processor's own EPA/play
 * (EPA / carries rounds to it, or no carry is left and EPA/play is null); otherwise the
 * plays do not explain the row and it is returned as it came.
 */

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A play the rusher box counts as a carry that is not a scrimmage rush: a sack the parser files as a QB carry, or a
 * kneel (a non-scrimmage play). Decided by the play's type, never by a missing EPA alone: a designed run whose EPA
 * is missing for a data reason is still a carry (#540 follow-up review).
 */
export const isNoEpaRush = (p: any): boolean =>
    p?.sack === true || p?.sack_vec === true || p?.scrimmage_play === false || /kneel/i.test(String(p?.play_type ?? ''));

export function rushOverEpaPlays<T extends Record<string, any>>(rows: T[], plays: any[]): T[] {
    const out: T[] = [];
    for (const r of rows) {
        const name = r.rusher_player_name;
        const dropped = name ? plays.filter((p) =>
            p?.rusher_player_name === name && String(p?.pos_team) === String(r.pos_team)
            && (p?.rush === true || p?.sack === true || p?.sack_vec === true) && isNoEpaRush(p)) : [];
        if (!dropped.length) { out.push(r); continue; }
        const car = (num(r.Car) ?? 0) - dropped.length;
        const yds = (num(r.Yds) ?? 0) - dropped.reduce((s, p) => s + (num(p.yds_rushed) ?? num(p.statYardage) ?? 0), 0);
        const epp = num(r.EPA_per_Play);
        // half a hundredth: the processor may round EPA_per_Play to 2 places
        const agrees = car > 0 ? epp != null && Math.abs((num(r.EPA) ?? 0) / car - epp) <= 0.0051 : epp == null;
        if (!agrees) { out.push(r); continue; }
        if (car > 0) out.push({ ...r, Car: car, Yds: yds, YPC: yds / car });
    }
    return out;
}
