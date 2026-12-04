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

type SpotStatus = { period?: unknown, type?: { name?: unknown, state?: unknown } | null } | null | undefined

/**
 * Whether a live game is in a break whose next snap is not the last play's end: halftime, and the end of the 2nd
 * period or of the 4th or later (regulation, an overtime period), each of which restarts with a kickoff or a new
 * possession. ESPN keeps such a game 'in', and the processed plays carry no end-of-half play, so the last snap's end
 * would show a down that is never played. The breaks after the 1st and 3rd periods carry the spot over.
 * (slateSort.ts redZoneNow skips halftime for the same reason.)
 */
export function spotBreak(status: SpotStatus): boolean {
    const name = String(status?.type?.name ?? '');
    if (name === 'STATUS_HALFTIME') return true;
    if (name !== 'STATUS_END_PERIOD') return false;
    const period = Number(status?.period);
    return period === 2 || period >= 4;
}
