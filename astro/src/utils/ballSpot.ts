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
