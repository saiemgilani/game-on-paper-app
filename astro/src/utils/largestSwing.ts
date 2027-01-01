/**
 * The play whose `value` (EPA, WPA) is furthest from zero, gain or loss: how the game page ranks its Big Plays and Most
 * Important Plays. By the largest gain alone, a drive that ended in an interception named a four-yard run. A play
 * without a number ranks last, and the first play wins a tie.
 */
export function largestSwing<P>(plays: P[], value: (play: P) => number | null | undefined): P {
    const size = (p: P) => Math.abs(value(p) ?? NaN);
    return plays.reduce((best, play) => (size(play) > size(best) || (Number.isNaN(size(best)) && !Number.isNaN(size(play))) ? play : best));
}
