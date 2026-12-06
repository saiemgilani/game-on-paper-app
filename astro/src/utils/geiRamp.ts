import { roundNumber } from './misc';

export interface GeiRamp {
    pctl: number | null
    /** ' hulk-bg-level-<0-9>' (leading space), or null in the middle two steps and with no ladder */
    ramp_class: string | null
    min: number | string | null
    mid: number | string | null
    max: number | string | null
}

/**
 * Where a game's GEI sits on the season's GEI ladder, and the cell colour class for it: the Win Probability line's
 * GEI chip. Moved out of WinProbabilityChart.svelte unchanged so the game page's server-rendered line
 * ('static-wp-line') colours it exactly as the chart does.
 */
export function geiRamp(percentiles: { GEI?: unknown }[], input: number): GeiRamp {
    const none: GeiRamp = { pctl: null, ramp_class: null, min: null, mid: null, max: null };
    if (percentiles.length == 0) return none;
    const basePctls = percentiles.map((item) => parseFloat(item['GEI'] as any));
    basePctls.sort((a, b) => a - b);
    if (basePctls[0] == null || basePctls.length == 0) return none;
    const pctls = basePctls.filter((item) => item <= parseFloat(input as any));
    const value = pctls.length / 100;
    const step = Math.round(value / 0.1);
    const clampedStep = Math.min(Math.max(step, 0), 9);
    const range = {
        min: roundNumber(basePctls[0], 2, 2),
        mid: roundNumber(basePctls[Math.floor(basePctls.length / 2)], 2, 2),
        max: roundNumber(basePctls[basePctls.length - 1], 2, 2),
    };
    if (clampedStep == 4 || clampedStep == 5) return { pctl: pctls.length, ramp_class: null, ...range };
    return { pctl: pctls.length, ramp_class: ` hulk-bg-level-${clampedStep}`, ...range };
}
