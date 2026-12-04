/**
 * The target tree's receiver shading ('target-tree-epa'): each receiver's arc is tinted by his EPA per
 * target against the league's, green above and purple below (the site's good/bad pair, never red), with
 * up to four steps of depth. A receiver with few targets is pulled toward the league figure first, so
 * a 1-for-1 game does not paint the deepest green.
 */
import type { League } from './league';

/**
 * EPA per target over the targets that name a receiver, by league. cfb: 0.302 in 2025's adv_player_usage
 * (sum target_epa / sum targets, every game). nfl has no figure until its usage rows carry target_epa.
 */
export const TARGET_EPA_BASE: Partial<Record<League, number>> = { cfb: 0.30 };

/** Targets' worth of the league figure blended into a receiver's own: 8 targets weigh as much as the prior. */
export const SHRINK_TARGETS = 8;
/** EPA per target from the league figure per step of shade. */
export const STEP_EPA = 0.1;
export const MAX_STEP = 4;
/**
 * Seasons whose play-by-play names the receiver on 55% or fewer of the incompletions, so the targets that name one
 * are mostly catches and every receiver's EPA per target runs high. cfb (espn_cfb_adv_player_usage, 2026-12-04
 * rebuild): incompletions naming a receiver 0.3% in 2004, 49.8% in 2008, 54.1% in 2021, 19-47% in 2022-2024, against
 * 56-73% in the other seasons to 2020 and 86% in 2025; named targets 74-100% caught in these, 65-71% in the rest. Not shaded.
 */
export const LOW_ATTRIBUTION_SEASONS: Partial<Record<League, readonly number[]>> = { cfb: [2004, 2008, 2021, 2022, 2023, 2024] };
/**
 * The share of the team's targets that must name a receiver before the arcs are shaded, for one game whose
 * play-by-play lost its receivers. Some targets never have one (a throwaway, a spike): a 2019 cfb team season,
 * whose named targets are 68% caught, names 83-93% (10th-90th percentile); 2025 92-97%; a 2026 game 90% or more
 * in 95 of 100.
 */
export const MIN_NAMED_SHARE = 0.8;

/** Why a tree's arcs are not shaded, or null when they are. */
export function shadeBlock(league: League | undefined, year: number | undefined, named: number, total: number): 'season' | 'named' | null {
    if (league && year != null && LOW_ATTRIBUTION_SEASONS[league]?.includes(year)) return 'season';
    return total > 0 && named / total >= MIN_NAMED_SHARE ? null : 'named';
}

/** The league figure, or null when the league has none (no shading). */
export const targetEpaBase = (league: League | undefined): number | null => (league && TARGET_EPA_BASE[league]) ?? null;

/** EPA per target after the pull toward the league figure. */
export function shrunkEpaPerTarget(targetEpa: number, targets: number, base: number): number {
    return (targetEpa + SHRINK_TARGETS * base) / (targets + SHRINK_TARGETS);
}

/**
 * The shade step, -MAX_STEP..MAX_STEP: one per STEP_EPA the shrunk EPA per target sits from the league figure,
 * positive above it. Null with no league figure, no target EPA or no targets.
 */
export function targetEpaStep(targetEpa: number | null | undefined, targets: number, league: League | undefined): number | null {
    const base = targetEpaBase(league);
    if (base == null || targetEpa == null || !Number.isFinite(targetEpa) || !(targets > 0)) return null;
    const diff = shrunkEpaPerTarget(targetEpa, targets, base) - base;
    // the epsilon keeps a value exactly on a step boundary (0.4 - 0.3) from rounding down a step
    const step = Math.min(MAX_STEP, Math.floor(Math.abs(diff) / STEP_EPA + 1e-9));
    return step === 0 ? 0 : Math.sign(diff) * step;
}

/** The arc's fill for a step: the site's green / purple text colour, deeper with the step; null keeps the neutral fill. */
export function stepFill(step: number | null): { cls: 'hulk-text-green' | 'hulk-text-purple', opacity: number } | null {
    if (step == null || step === 0) return null;
    return { cls: step > 0 ? 'hulk-text-green' : 'hulk-text-purple', opacity: 0.2 + 0.15 * Math.abs(step) };
}
