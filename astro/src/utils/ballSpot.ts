// TFD-15: where the ball is, from the last processed play's end state (the next snap's spot).
// `end.yardLine` is yards from the HOME goal line; it agrees with ESPN's down-and-distance text on every
// play of the two real fixtures, where `end.yardsToEndzone` carries a 99 sentinel on some (a kneel, a
// 3rd-down incompletion that leaves 4th & 25) and the pre-2025 touchback on an NFL kickoff. So the spot is read from yardLine.

export type BallSpot = {
    /** Yards from the AWAY goal line, 1-99: the strip draws the away end zone on the left, as the header names the away team first. */
    x: number
    offense: 'home' | 'away'
    /** Yards to the goal line the offense attacks. */
    toGo: number
    redZone: boolean
    /** ESPN's "3rd & 4 at CLE 12"; null when the payload has none. */
    downDistance: string | null
}

type SpotPlay = { type?: { text?: string } | null, end?: PlayEnd | null }

/**
 * The play whose end state is the spot: the latest one that is not a timeout. ESPN's NFL "Official Timeout" plays
 * carry the home team as pos_team whoever has the ball (13 of 35 disagree with the next snap's offense across two
 * real games), and a timeout is often the latest play during a live game.
 */
export function latestSpotPlay<P extends SpotPlay>(plays: readonly P[] | null | undefined): P | undefined {
    return plays?.findLast((p) => !/timeout/i.test(p?.type?.text ?? ''));
}

type PlayEnd = { down?: unknown, yardLine?: unknown, downDistanceText?: unknown, pos_team?: { id?: unknown } | null, team?: { id?: unknown } | null }

/** The live spot, or null whenever it is not a scrimmage down (pregame, after a score, a kickoff in the air) or the ids don't match. */
export function ballSpot(lastPlay: { end?: PlayEnd | null } | null | undefined, homeId: unknown, awayId: unknown): BallSpot | null {
    const end = lastPlay?.end;
    const down = Number(end?.down);
    const yardLine = Number(end?.yardLine);
    if (!end || !(down >= 1 && down <= 4) || !(yardLine > 0 && yardLine < 100)) return null;
    const pos = String(end.pos_team?.id ?? end.team?.id ?? '');
    const offense = pos === String(homeId) ? 'home' : pos === String(awayId) ? 'away' : null;
    if (!offense || String(homeId) === String(awayId)) return null;
    const x = 100 - yardLine;
    // home attacks the away goal (left, x = 0); away attacks the home goal (right, x = 100)
    const toGo = offense === 'home' ? x : yardLine;
    return { x, offense, toGo, redZone: toGo <= 20, downDistance: typeof end.downDistanceText === 'string' && end.downDistanceText ? end.downDistanceText : null };
}

type SpotStatus = { period?: unknown, type?: { name?: unknown } | null } | null | undefined

/** A restart follows the end of the 2nd period and of the 4th or later: a kickoff, or college overtime's new possession at the 25. */
const restartsAfter = (period: number) => period === 2 || period >= 4;

/**
 * Whether the last play's end is not the next snap's spot, because a restart came between them:
 * - a live game in such a break: halftime, or the end of the 2nd, 4th or a later period. ESPN keeps it 'in', and the
 *   processed plays carry no end-of-half play, so the last snap's end would show a down that is never played;
 * - the next period has begun, but its first play is not processed yet: the last play is still from before the restart.
 * The breaks after the 1st and 3rd periods carry the spot over. An NFL playoff overtime period also carries it over;
 * it counts as a restart here, which hides a valid strip rather than showing a wrong one.
 * (slateSort.ts redZoneNow skips halftime for the same reason.)
 */
export function spotBreak(status: SpotStatus, lastPlay?: { period?: unknown } | null): boolean {
    const name = String(status?.type?.name ?? '');
    const period = Number(status?.period);
    if (name === 'STATUS_HALFTIME') return true;
    if (name === 'STATUS_END_PERIOD' && restartsAfter(period)) return true;
    const raw = lastPlay?.period;
    const playPeriod = Number(typeof raw === 'object' && raw !== null ? (raw as { number?: unknown }).number : raw);
    if (!(playPeriod >= 1) || !(period > playPeriod)) return false;
    // any boundary from the play's period up to the current one that restarts play
    for (let p = playPeriod; p < period; p++) if (restartsAfter(p)) return true;
    return false;
}
