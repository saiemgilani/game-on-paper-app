/**
 * Can the offense kneel it out? (/kneel, 'football-kneel-out'). Rules alone, the same in college and the NFL since college football added its
 * two-minute stop in 2024: 40 seconds between plays with the clock running, a stop at 2:00, and the defense's timeouts.
 */
/** Seconds a kneel takes, snap to whistle: an assumption the page states. */
export const KNEEL_SECONDS = 2;
/** Seconds burned between the whistle and the next snap: the 40-second clock, snapped with one left. */
export const RUNOFF_SECONDS = 39;
export const TWO_MINUTES = 120;
export const MAX_SECONDS = 300;

export interface KneelState { seconds: number; down: number; timeouts: number; running: boolean }
export interface KneelStep { down: number; snap: number; whistle: number; /** what ended the wait before the next snap */ after: 'runs' | 'timeout' | 'two-minute' | 'over' }
export interface KneelPlan { /** left on the clock after the last kneel, 0 when it runs out */ left: number; steps: KneelStep[] }

/** The wait after a play (or before the first snap): how far the clock runs, and whether the 2:00 stop cut it short. */
function wait(at: number): { at: number; stopped: boolean } {
    return at > TWO_MINUTES && at - RUNOFF_SECONDS <= TWO_MINUTES ? { at: TWO_MINUTES, stopped: true } : { at: Math.max(0, at - RUNOFF_SECONDS), stopped: false };
}
/** A defense that gains nothing by waiting stops the clock at once. */
const better = (stop: KneelPlan, run: KneelPlan): KneelPlan => (stop.left > run.left || (stop.left === run.left && stop.left > 0) ? stop : run);
function play(at: number, down: number, timeouts: number): KneelPlan {
    // a play in progress is not stopped at 2:00, but the clock stops when it ends
    const whistle = Math.max(0, at - KNEEL_SECONDS);
    const step = { down, snap: at, whistle };
    if (whistle === 0) return { left: 0, steps: [{ ...step, after: 'over' }] };
    if (down === 4) return { left: whistle, steps: [{ ...step, after: 'over' }] };
    const crossed = at > TWO_MINUTES && whistle <= TWO_MINUTES;
    const next = crossed ? { at: whistle, stopped: true } : wait(whistle);
    const go = (from: number, left: number, after: KneelStep['after']): KneelPlan => {
        if (from === 0) return { left: 0, steps: [{ ...step, after }] };
        const rest = play(from, down + 1, left);
        return { left: rest.left, steps: [{ ...step, after }, ...rest.steps] };
    };
    const run = go(next.at, timeouts, next.stopped ? 'two-minute' : 'runs');
    if (!timeouts || crossed) return run;
    const stop = go(whistle, timeouts - 1, 'timeout');
    return better(stop, run);
}
/** Kneeling on every down that is left, against a defense using its timeouts as well as it can. */
export function kneelPlan({ seconds, down, timeouts, running }: KneelState): KneelPlan {
    if (!running) return play(seconds, down, timeouts);
    const next = wait(seconds);
    const run = next.at === 0 ? { left: 0, steps: [] } : play(next.at, down, timeouts);
    if (!timeouts) return run;
    const stop = play(seconds, down, timeouts - 1);
    return better(stop, run);
}
/** The most time the offense can be sure to kneel away, the clock stopped at the first snap: the largest start from which it runs out. */
export function mostKneeled(down: number, timeouts: number): number {
    let best = 0;
    for (let s = 1; s <= MAX_SECONDS; s++) if (kneelPlan({ seconds: s, down, timeouts, running: false }).left === 0) best = s; else break;
    return best;
}
export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const PARAMS = { seconds: [1, MAX_SECONDS], down: [1, 4], timeouts: [0, 3] } as const;
export const KNEEL_START: KneelState = { seconds: 110, down: 1, timeouts: 1, running: false };
export const encodeKneel = (s: KneelState): string => [s.seconds, s.down, s.timeouts, s.running ? 1 : 0].join('-');
export function decodeKneel(text: string | null): KneelState {
    const m = /^(\d{1,3})-(\d)-(\d)-([01])$/.exec(text ?? '');
    if (!m) return { ...KNEEL_START };
    const v = { seconds: Number(m[1]), down: Number(m[2]), timeouts: Number(m[3]) };
    return (Object.keys(PARAMS) as (keyof typeof PARAMS)[]).every((k) => v[k] >= PARAMS[k][0] && v[k] <= PARAMS[k][1]) ? { ...v, running: m[4] === '1' } : { ...KNEEL_START };
}
